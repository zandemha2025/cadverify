// Keep the handoff visible after a successful repricing changes the active filter.
import { checkWorkspace } from "./workspace-browser.mjs";
import { approvedUse } from "./approved-use.mjs";

await checkWorkspace(async (workspace) => {
  const { p, team, rec, open, button, link, req, view, txt } = workspace;
  const { approved } = await approvedUse(workspace);
  const use = "usages/" + approved.id;
  const queue = "/app/decisions?status=reviewed&role=write";
  const form = (page) => page.getByRole("group", { name: "Uses on this page" });
  const choose = async (page) => {
    await page.goto(queue);
    await link(page, "Calculate selected uses").click();
    await form(page).getByRole("checkbox").check();
    await page.getByRole("checkbox", { name: /I understand this supersedes/ }).check();
  };
  const editor = await open(team.editor, 390, 780);
  await choose(editor);
  const history = (await req(p, use + "/history")).data;
  const delegation = history.grants.find((g) => g.user_id === team.editor.id && g.action === "write");
  const second = await open(team.editor, 1280, 790);
  await choose(second);

  await editor.context().setOffline(true);
  const [response] = await Promise.all([
    second.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/usages/decision-batch")),
    button(second, "Calculate batch").click(),
  ]);
  rec("Reviewed use was priced once", response.status() === 201);
  const packet = await response.json();
  const recorded = second.getByRole("list", { name: "Recorded calculations" });
  const [entry] = packet.decisions;
  rec(
    "The new price needs fresh reviews",
    !entry.release_ready && entry.missing_seats.length === 3 && entry.id !== approved.decision.id,
  );
  const now = await req(second, "usages?status=reviewed&role=write");
  rec("The signed filter is now empty", now.status === 200 && now.data.count === 0);
  await Promise.race([recorded.waitFor(), txt(second, "No editable uses on this page").waitFor()]);
  await second.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await view(second, "receipt");
  rec(
    "Completing the last reviewed use keeps its original receipt visible",
    (await recorded.isVisible()) && (await recorded.textContent())?.includes(entry.snapshot_hash.slice(0, 16)),
  );
  await editor.context().setOffline(false);
  await txt(editor, "No editable uses on this page")
    .waitFor({ timeout: 4000 })
    .catch(() => {});
  await view(editor, "stale-selection");
  rec(
    "A stale second selection cannot replace the new price",
    !(await form(editor).isVisible()) && !(await button(editor, "Calculate batch").isVisible()),
  );
  await editor.goto("/app/decisions?batch=1");
  await form(editor).getByRole("checkbox").check();
  const online = async (page = editor) => {
    const request = page.waitForResponse(
      (r) => r.request().method() === "GET" && new URL(r.url()).pathname.endsWith("/usages"),
      { timeout: 4000 },
    );
    await page.context().setOffline(true);
    await page.context().setOffline(false);
    const response = await request;
    await response.finished();
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    return response;
  };
  await online();
  rec("Refreshing unchanged work keeps the exact selection", await form(editor).getByRole("checkbox").isChecked());
  const revoked = await req(p, use + "/grants/" + delegation.id + "/revoke", "POST", {
    expected_version: 1,
    command_id: crypto.randomUUID(),
    reason: "End of cost review",
  });
  rec("The owner ends the edit assignment", revoked.status === 200);
  await online();
  await txt(editor, "No editable uses on this page").waitFor({ timeout: 4000 });
  await view(editor, "expired-selection");
  rec(
    "A withdrawn editor loses the calculate action and keeps read-only history",
    !(await button(editor, "Calculate batch").isVisible()) && (await req(editor, use)).data.decision.id === entry.id,
  );
  const changed = await req(p, use + "/decisions", "POST", {
    expected_version: 1,
    command_id: crypto.randomUUID(),
    expected_decision_id: entry.id,
    rerun: true,
  });
  rec("The owner can record a new calculation", changed.status === 201 && changed.data.id !== entry.id);
  await online(second);
  await txt(second, "Historical result").waitFor({ timeout: 4000 });
  rec(
    "A later calculation retires the quoted figure on the open receipt",
    (await txt(second, "No current price").isVisible()) &&
      (await recorded.textContent())?.includes(entry.snapshot_hash.slice(0, 16)),
  );
  await view(second, "historical-receipt");
  const read = history.grants.find((g) => g.user_id === team.editor.id && g.action === "read");
  const ended = await req(p, use + "/grants/" + read.id + "/revoke", "POST", {
    expected_version: 1,
    command_id: crypto.randomUUID(),
    reason: "End of receipt access",
  });
  rec("The owner ends the read assignment", ended.status === 200);
  await online(second);
  await txt(second, "This use is no longer available.").waitFor({ timeout: 4000 });
  rec(
    "A withdrawn reader loses the receipt details and link",
    !(await recorded.textContent())?.includes(entry.snapshot_hash.slice(0, 16)) &&
      (await recorded.getByRole("link").count()) === 0 &&
      (await req(second, use)).status === 404,
  );
  await view(second, "withdrawn-receipt");
  await link(second, "Work queue").last().click();
  await txt(second, "No matching uses").waitFor();
  rec("A fresh queue no longer includes the old reviewed row", (await second.locator("[data-entry]").count()) === 0);
  await Promise.all([second.context().close(), editor.context().close()]);
});
