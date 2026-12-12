// Signed seat changes across tabs. The API and credentials come from the disposable workspace fixture.
import { checkWorkspace } from "./workspace-browser.mjs";
import { approvedUse } from "./approved-use.mjs";

await checkWorkspace(async (workspace) => {
  const { p, team, rec, open, req, button, link, view, section, by, clickFor, noClip } = workspace;
  const { approved } = await approvedUse(workspace);
  const endpoint = "usages/" + approved.id;
  const detail = "/app/decisions?usage=" + approved.id;
  const action = endpoint + "/decisions/" + approved.decision.id + "/reviews";
  const quality = await open(team.quality, 390, 842);
  quality.setDefaultTimeout(8000);
  const writes = [];
  quality.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname.endsWith(action)) writes.push(r.postDataJSON());
  });
  const send = async (page, route, values, expected = 200) => {
    const result = await req(page, route, "POST", {
      command_id: crypto.randomUUID(),
      expected_version: 1,
      reason: "Synthetic handover",
      ...values,
    });
    rec("Scoped " + route.split("/").at(-1) + " returns " + expected, result.status === expected);
    return result.data;
  };
  const reopen = async (page) => {
    const response = page.waitForResponse(
      (r) => r.request().method() === "GET" && new URL(r.url()).pathname.endsWith("/" + endpoint),
      { timeout: 6500 },
    );
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    return (await response).status();
  };
  const sign = async () => quality.getByRole("checkbox", { name: /I checked the revision/ }).check();
  const reason = by(quality, "Reason for review");
  const form = section(quality, "Withdraw my review");
  const active = () => req(quality, endpoint).then((r) => r.data);
  const original = approved.decision.reviews.find((r) => r.seat === "quality");
  const text = "Review · 校验 · تجربة " + "Q".repeat(1850);
  await quality.goto(detail);
  await form.click();
  await reason.fill(text);
  await sign();
  await send(quality, action, {
    action: "approve",
    seat: "quality",
    snapshot_hash: approved.decision.snapshot_hash,
    expected_grant_id: original.grant_id,
    expected_review_id: original.id,
  });
  await clickFor(quality, "Withdraw review", "/reviews", 409);
  const head = await active();
  const latest = head.decision.reviews.at(-1);
  rec(
    "Old tab cannot withdraw a replacement signature",
    latest.action === "approve" && latest.id !== original.id && writes.at(-1).expected_review_id === original.id,
  );
  const failure = quality.getByRole("alert").filter({ hasText: "Your review was not saved" });
  await failure.waitFor({ timeout: 3500 });
  await view(quality, "stale-signature");
  await button(quality, "Refresh").click();
  await form.click();
  await reason.fill(text);
  await sign();
  await reason.focus();
  rec("Refresh active authority", (await reopen(quality)) === 200);
  await noClip(quality, 320, "rtl");
  rec(
    "Current scope keeps unsaved text, focus and acknowledgement",
    (await reason.inputValue()) === text &&
      (await reason.evaluate((e) => e === document.activeElement)) &&
      (await quality.getByRole("checkbox", { name: /I checked the revision/ }).isChecked()),
  );
  await view(quality, "current-draft", true);
  await noClip(quality, 390);
  await quality.context().setOffline(true);
  await quality.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  const recovered = quality.waitForResponse(
    (r) => r.request().method() === "GET" && new URL(r.url()).pathname.endsWith("/" + endpoint),
  );
  await quality.context().setOffline(false);
  rec("Reconnect rechecks live authority", (await recovered).ok());
  await reason.waitFor();
  rec("Unchanged authority keeps unsaved work across reconnect", (await reason.inputValue()) === text);
  await p.goto(detail);
  await link(p, "Review supplier access").waitFor();
  await send(p, endpoint + "/grants/" + original.grant_id + "/revoke", {});
  const next = await send(
    p,
    endpoint + "/grants",
    {
      user_id: team.quality.id,
      action: "quality",
      expires_at: new Date(Date.now() + 86400000).toISOString(),
    },
    201,
  );
  await clickFor(quality, "Withdraw review", "/reviews", 409);
  rec(
    "Stale authority fails even for the same actor",
    (await active()).decision.reviews.at(-1).id === latest.id &&
      writes.at(-1).expected_grant_id === original.grant_id,
  );
  await reopen(p);
  await link(p, "Review supplier access").waitFor({ state: "hidden" });
  await view(p, "issuer-held", true);
  await reopen(quality);
  const approve = section(quality, "Review as quality");
  await approve.waitFor();
  await approve.click();
  rec(
    "New delegation cannot inherit old signature or draft",
    !(await form.count()) && (await reason.inputValue()) === "",
  );
  await view(quality, "fresh-authority", true);
  await quality.getByRole("combobox", { name: /Quality decision/ }).selectOption("approve");
  await reason.fill("New scope reviewed by the same person");
  await sign();
  let saved;
  await quality.route(
    "**/reviews?*",
    async (route) => {
      const response = await route.fetch();
      saved = (await response.json()).reviews.at(-1);
      await route.abort("timedout");
    },
    { times: 1 },
  );
  await button(quality, "Record review").click();
  await quality.locator(".desk-problem:visible").first().waitFor();
  rec(
    "Lost acknowledgement preserves signed reason",
    (await reason.inputValue()) === "New scope reviewed by the same person",
  );
  const confirmed = await clickFor(quality, "Record review", "/reviews");
  rec(
    "Interrupted save replays exactly one signature",
    saved?.id === confirmed.reviews.at(-1).id &&
      confirmed.reviews.filter((r) => r.grant_id === next.id).length === 1 &&
      writes.at(-1).command_id === writes.at(-2).command_id,
  );
  await form.waitFor();
  rec(
    "New review pins full current grant and previous event",
    writes.at(-1).expected_grant_id === next.id &&
      writes.at(-1).expected_review_id === latest.id &&
      (await active()).decision.release_ready,
  );
  await reopen(p);
  await link(p, "Review supplier access").waitFor();
  await form.click();
  await reason.fill("Unsaved at role change");
  await send(p, endpoint + "/grants/" + next.id + "/revoke", {});
  await reopen(quality);
  await form.waitFor({ state: "hidden" });
  rec("No stale form after reviewer loses authority", !(await reason.count()) && !(await approve.count()));
  const history = (await req(p, endpoint + "/history")).data;
  const read = history.grants.find((g) => g.action === "read" && g.user_id === team.quality.id);
  await send(p, endpoint + "/grants/" + read.id + "/revoke", {});
  rec("Read access ends on return", (await reopen(quality)) === 404);
  await button(quality, "History").waitFor({ state: "hidden" });
  rec("Details clear without an explicit refresh", !(await quality.locator(".desk-record-head").count()));
  await view(quality, "access-ended");
});
