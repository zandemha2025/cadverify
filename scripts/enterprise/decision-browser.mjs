import { checkWorkspace } from "./workspace-browser.mjs";
import { approveDrawing } from "./approved-drawing.mjs";

await checkWorkspace(async (workspace) => {
  const { p, team, rec, open, button, link, view, txt, req } = workspace;
  const { pathQ, summary, field, choose, clickWait, ready, findUse, uses, safe } = await approveDrawing(workspace);
  // A withdrawal and two competing edits reopen the decision.
  {
    const a = await findUse(p);
    const cid = a.id;
    // The document suppresses analytics. Only a deliberate withdrawal can change the account.
    const profiles = [];
    const isProfile = (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/auth/profile";
    const observe = (r) => {
      if (isProfile(r)) profiles.push(r.postDataJSON());
    };
    await p.evaluate(() => {
      localStorage.setItem("scalecad_privacy_choices_v3",
        JSON.stringify({ analytics: true, recordings: false, visitors: false }));
    });
    p.on("request", observe);
    await ready(p, cid);
    const disabled = await p.locator("html").getAttribute("data-processors");
    const initialWrites = profiles.length;
    const [withdrawal] = await Promise.all([
      p.waitForResponse((r) => isProfile(r.request())),
      p.evaluate(() => {
        const choices = { analytics: false, recordings: false, visitors: false };
        localStorage.setItem("scalecad_privacy_choices_v3", JSON.stringify(choices));
        window.dispatchEvent(new CustomEvent("scalecad:privacy-choices", { detail: choices }));
      }),
    ]);
    p.off("request", observe);
    rec(
      "A tracking-free decision changes consent only on explicit withdrawal",
      disabled === "off" && initialWrites === 0 && withdrawal.ok() && profiles.length === 1 &&
        profiles[0].analytics_consent === false && Object.keys(profiles[0]).length === 1,
    );
    const q = await open(team.quality);
    await ready(q, cid);
    await summary(q, "Withdraw my review").click();
    await field(q, "reason").fill("Certificate check reopened");
    await q.getByRole("checkbox", { name: /I checked the revision/ }).check();
    let d = await clickWait(q, "Withdraw review", /\/reviews$/);
    rec(
      "Approved snapshot blocked immediately after withdrawal",
      !d.release_ready && d.status === "blocked" && d.missing_seats.length === 1 && d.missing_seats[0] === "quality",
    );
    await ready(p, cid);
    await txt(p, "Independent reviews").waitFor();
    rec("owner release workflow removed", (await link(p, "Review supplier access").count()) === 0);
    await view(p, "withdrawn");
    const editor = await open(team.editor);
    await ready(editor, cid);
    for (const page of [p, editor]) {
      await button(page, "Requirements").click();
      await button(page, "Edit requirements").click();
      await field(page, "quantity").waitFor();
    }
    await field(p, "quantity").fill("310");
    await choose(editor, "tolerance_class", "precision");
    const changed = await clickWait(editor, "Save revision", /\/usages\/[A-Za-z0-9]+$/, 200, "PATCH");
    rec(
      "changed requirement supersedes only usage A",
      changed.version === 2 &&
        changed.status === "superseded" &&
        changed.estimate == null &&
        changed.requirements.tolerance_class === "precision" &&
        changed.requirements.quantity === 250,
    );
    await clickWait(p, "Save revision", /\/usages\/[A-Za-z0-9]+$/, 409, "PATCH");
    await p.getByText("Another editor saved", { exact: false }).waitFor();
    rec("conflict retains draft", (await field(p, "quantity").inputValue()) === "310");
    await view(p, "version-conflict");
    await button(p, "Discard my draft and load v2").click();
    await button(p, "History").click();
    await summary(p, "Requirements v1").click();
    await p.locator(".desk-old").filter({ hasText: "standard" }).waitFor();
    await summary(p, "superseded").click();
    const output = p.getByText(/Historical output/);
    await output.waitFor();
    await view(p, "history");
    const hist = await req(p, "usages/" + cid + "/history");
    const old = hist.data.decisions[0];
    const unitPrice = a.estimate.unit_cost_usd.toLocaleString("en-US", {
      style: "currency", currency: "USD", maximumFractionDigits: 6,
    });
    rec(
      "old snapshot and all four signatures remain",
      hist.data.requirements.length === 2 &&
        old.reviews.length === 4 &&
        old.snapshot_hash === a.decision.snapshot_hash &&
        old.estimate === null &&
        old.historical_estimate?.unit_cost_usd === a.estimate.unit_cost_usd &&
        (await output.innerText()).includes(`250 units · ${unitPrice} each`),
    );
    const b = (await uses(p)).find((x) => x.id !== cid);
    rec(
      "other duty remains untouched",
      b.version === 1 && b.requirements.tolerance_class === "standard" && b.requirements.quantity === 120,
    );
    await button(p, "Decision").click();
    d = await clickWait(p, "Calculate this use", /\/decisions$/, 201);
    rec(
      "Re-run is distinct, independent review required",
      !d.release_ready &&
        d.snapshot_hash !== a.decision.snapshot_hash &&
        d.missing_seats.length === 3 &&
        d.version === 2 &&
        !d.reviews.length,
    );
    await view(p, "review-again");
  }

  // Keyboard return, offline recovery and mirrored layouts.
  {
    const a = await findUse(p);
    await p.goto(pathQ);
    await p.locator("[data-entry]").first().waitFor();
    await summary(p, "Filters").click();
    await field(p, "site").fill("Plant North");
    await button(p, "Save filters in tab").click();
    await button(p, "Apply filters").click();
    await txt(p, "1 use within your access").waitFor();
    rec("site and owner in URL", new URL(p.url()).searchParams.get("site") === "Plant North");
    const l = p.locator('[data-entry="' + a.id + '"]');
    await l.focus();
    await p.keyboard.press("Enter");
    await button(p, "History").waitFor();
    await link(p, "Work queue").last().click();
    await txt(p, "1 use within your access").waitFor({ timeout: 2500 });
    rec("focus returns to selected use", await l.evaluate((e) => document.activeElement === e));
    await link(p, "Reset").click();
    await txt(p, "2 uses within your access").waitFor();
    await summary(p, "Filters").click();
    await button(p, "Use saved filters").click();
    await txt(p, "1 use within your access").waitFor();
    await p.reload();
    await txt(p, "1 use within your access").waitFor();
    rec("tab filter persisted against reload", (await field(p, "site").inputValue()) === "Plant North");
    await p.context().setOffline(true);
    await button(p, "Refresh").click();
    await p.locator(".desk-problem").waitFor();
    rec("offline error recovery offered", await button(p, "Retry").isVisible());
    await view(p, "offline");
    const queueRead = (request) => request.method() === "GET" && new URL(request.url()).pathname.endsWith("/usages");
    const [miss] = await Promise.all([p.waitForEvent("requestfailed", queueRead), button(p, "Retry").click()]);
    await p.locator(".desk-problem").waitFor();
    rec(
      "Offline retry sends a new read and stays recoverable",
      !!miss.failure() && (await button(p, "Retry").isVisible()),
    );
    // A real reconnect initiates a read and immediately removes the Retry button.
    const [restored] = await Promise.all([
      p.waitForResponse((r) => queueRead(r.request())),
      p.context().setOffline(false),
    ]);
    await txt(p, "1 use within your access").waitFor();
    rec(
      "Reconnect restores the exact filtered use without a click",
      restored.status() === 200 &&
        (await restored.json()).items[0]?.id === a.id &&
        (await l.isVisible()) &&
        !(await button(p, "Retry").isVisible()),
    );
    await view(p, "online");
    await link(p, "Reset").click();
    await txt(p, "2 uses within your access").waitFor();
    for (const w of [1440, 1280, 768, 390, 320]) {
      await p.setViewportSize({ width: w, height: w === 320 ? 640 : 830 });
      for (const dir of ["ltr", "rtl"]) {
        await p.locator("html").evaluate((e, d) => (e.dir = d), dir);
        await safe(p, "Queue " + dir);
        await view(p, "list-" + w + "-" + dir);
      }
    }
  }
});
