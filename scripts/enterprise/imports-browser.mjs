import { createHash } from "node:crypto";
import { attachExport, uploadPracticeExport } from "./imports-fixture-browser.mjs";
import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(async ({ p, rec, team, open, button, by, txt, view, req, clickFor, section, noClip }) => {
  const path = "/app/decisions/imports";
  const go = async (page) => {
    page.setDefaultTimeout(9500);
    await page.goto(path);
    await page.getByRole("heading", { name: "Source imports", exact: true }).waitFor();
  };
  const has = async (page, phrase) => await page.getByText(phrase).first().waitFor();
  const choose = (page, name) => page.getByRole("combobox", { name });
  const field = (page, name) => page.getByRole("textbox", { name });
  const check = (page, name) => page.getByRole("checkbox", { name });
  const attach = async (code) => {
    const ex = await uploadPracticeExport({ p, req, rec }, code);
    rec(
      code + " has the exported control values",
      (await field(p, "File contents").inputValue()) === ex.content &&
        (await choose(p, /^Format/).inputValue()) === ex.format &&
        (await field(p, /^Exported at/).inputValue()) === ex.as_of &&
        (await p.getByRole("spinbutton", { name: /^Expected rows/ }).inputValue()) === String(ex.expected_rows) &&
        (await field(p, /^Allowed facilities/).inputValue()) === ex.allowed_sites.join("\n") &&
        (await field(p, /Cursor/).inputValue()) === ex.cursor &&
        (await check(p, /This export includes/).isChecked()),
    );
    return ex;
  };
  const start = async (code) => {
    await button(p, "New import").click();
    return attach(code);
  };
  const preview = async () => {
    const draft = await clickFor(p, "Preview import", "/imports/preview", 201);
    await has(p, "Reconciliation");
    await has(p, "Source rows");
    return draft;
  };
  const publish = async (batch) => {
    const btn = button(p, "Publish snapshot");
    await btn.waitFor();
    rec(batch.source + " requires explicit review", await btn.isDisabled());
    await check(p, /I checked the source/).check();
    const result = await clickFor(p, "Publish snapshot", "/" + batch.id + "/publish");
    await has(p, "Published in ScaleCAD");
    const { data: head } = await req(p, "imports/" + batch.id);
    rec(
      batch.source + " published hash equals read-back with zero external writes",
      result.applied === batch.counts.accepted &&
        head.active &&
        head.fresh &&
        !!result.snapshot_hash &&
        head.snapshot_hash === result.snapshot_hash &&
        head.external_writes === 0,
    );
    return head;
  };
  const history = async (page) => {
    await button(page, "Import history").click();
    await button(page, "New import").waitFor();
  };
  const review = async (page, label, cursor) => {
    await page
      .getByRole("article")
      .filter({ has: page.getByText("Current", { exact: true }) })
      .filter({ hasText: label + " · " + cursor })
      .getByRole("button", { name: /^Review/ })
      .click();
    await has(page, "Reconciliation");
  };
  let sampleRequests = 0;
  const trackSamples = (request) => {
    if (new URL(request.url()).pathname.includes("/imports/samples/")) sampleRequests++;
  };
  p.on("request", trackSamples);
  await go(p);
  await txt(p, "No imports yet").waitFor();
  rec("Admin starts with an empty scoped history", await txt(p, "No imports yet").isVisible());
  rec(
    "Empty history directs administrators to their own files",
    (await p.getByText(/review a CSV or JSON export/).isVisible()) &&
      !(await p.getByText(/Load example|review fictional records/i).count()),
  );
  await button(p, "New import").click();
  await field(p, "File contents").waitFor();
  p.off("request", trackSamples);
  rec(
    "New import starts blank without requesting or offering an example",
    sampleRequests === 0 && !(await button(p, "Load example").count()) &&
      !(await field(p, "File contents").inputValue()) && !(await field(p, /Cursor/).inputValue()) &&
      !(await check(p, /This export includes/).isChecked()),
  );
  await view(p, "new-import", true);
  const ex = await attach("sap");
  await noClip(p, 320);
  await noClip(p, 390, "rtl");
  await noClip(p, 1280);
  const original = Buffer.from("\ufeff" + ex.content.replaceAll("\n", "\r\n"));
  async function file(buffer) {
    await p.getByLabel(/^Choose file/).setInputFiles({ name: "demo.csv", mimeType: "text/csv", buffer });
  }
  await file(Buffer.from([0xff, 0xfe, 0xf6]));
  await has(p, "Unable to read UTF-8");
  rec("Bad UTF-8 clears the old file", (await field(p, "File contents").inputValue()) === "");
  await file(original);
  await has(p, "demo.csv");
  await section(p, "Column mapping").click();
  await field(p, /Currency totals/).fill("USD=92.51\nUSD=92.50");
  await button(p, "Preview import").click();
  await has(p, "contains a repeated name");
  rec("Repeated currency controls cannot silently override an earlier total",
    await p.getByText("contains a repeated name").first().isVisible());
  await field(p, /Currency totals/).fill("USD=92.51");
  await view(p, "controls", true);
  const failed = await preview();
  rec(
    "Inexact control totals quarantine the whole file",
    failed.status === "blocked" &&
      failed.issues.some((i) => i.includes("Control totals")) &&
      !(await button(p, "Publish snapshot").count()),
  );
  rec(
    "Original file digest preserves BOM and CRLF",
    failed.file_sha256 === createHash("sha256").update(original).digest("hex"),
  );
  await view(p, "bad-total", true);
  const edit = async () => await button(p, "Edit and preview again").click();
  await edit();
  await section(p, "Column mapping").click();
  rec("Draft retains the export settings", (await field(p, /Currency totals/).inputValue()) === "USD=92.51");
  await field(p, /Currency totals/).fill("USD=92.50");
  await check(p, /This export includes/).uncheck();
  const partial = await preview();
  rec(
    "Incomplete last page cannot publish",
    !partial.publishable && partial.status === "blocked" && !partial.complete,
  );
  await edit();
  await check(p, /This export includes/).check();
  const pending = await preview();
  const staleActor = await req(p, "imports/" + pending.id + "/publish?expected_actor_id=0", "POST", {
    digest: pending.digest,
  });
  rec(
    "Changed sign-in cannot publish a prepared file",
    staleActor.status === 409 && !(await req(p, "imports/" + pending.id)).data.active,
  );
  rec(
    "SAP partial receipt and reversal leave six outstanding",
    pending.summary.orders[0].outstanding === "6" && pending.summary.orders[0].received === "4",
  );
  rec("Unedited bytes survive both corrections", pending.file_sha256 === failed.file_sha256);
  await section(p, "Row 1 · 000017").click();
  await has(p, "Training label holder");
  await noClip(p, 390);
  await view(p, "material-mobile", true);
  await noClip(p, 1280);
  const first = await publish(pending);
  await section(p, "File identity and settings").click();
  rec(
    "The commitment to the original staged rows is visible",
    first.staged_sha256?.length === 64 &&
      (await p.getByText(first.staged_sha256, { exact: true }).first().isVisible()),
  );
  await section(p, "File identity and settings").click();
  await has(p, "Local simulation");
  rec("A first snapshot has no rollback target", !(await button(p, "Restore previous snapshot").count()));
  const { data: rows } = await req(p, "imports/" + pending.id + "/rows");
  rec(
    "Normalized identifiers keep leading zeroes",
    rows.rows[0].key === "000017" && rows.rows[2].normalized.line === "0010",
  );
  await view(p, "published", true);
  const reviewer = await open(team.deputy, 390, 844);
  await go(reviewer);
  const propose = async (ticket, value, isReverse = false) => {
    if (!isReverse) {
      await by(p, "Material key").fill("000017");
      await by(p, "Proposed description").fill(value);
    } else
      rec(
        "Reversal is prefilled from signed statement",
        (await by(p, "Material key").inputValue()) === "000017" &&
          (await by(p, "Proposed description").inputValue()) === value,
      );
    await by(p, "Change ticket").fill(ticket);
    const change = await clickFor(p, "Propose local change", "/proposals", 201);
    rec(
      "Signed local proposal " + ticket,
      change.statement.new === value &&
        change.local_simulation &&
        change.external_writes === 0 &&
        change.signature.length === 64,
    );
    await has(p, "A different administrator must approve");
    rec("No self-review control", !(await button(p, "Approve for simulation").count()));
    return change;
  };
  const approve = async (ticket, change, reject = false) => {
    await review(reviewer, "SAP", ex.cursor);
    await button(reviewer, ticket + " · proposed").click();
    const action = reject ? "Reject proposal" : "Approve for simulation";
    await button(reviewer, action).waitFor();
    rec("Review needs a reason", await button(reviewer, action).isDisabled());
    await by(reviewer, "Review reason").fill("Checked original revision, key and scope");
    await noClip(reviewer, 390, "rtl");
    await noClip(reviewer, 390);
    if (ticket === "TEST-01") await view(reviewer, "independent-review", true);
    const approved = await clickFor(reviewer, action, "/" + change.id + "/review");
    rec(
      "Independent signed decision " + ticket,
      approved.signature !== change.signature &&
        approved.statement.reviewer !== approved.statement.actor &&
        approved.status === (reject ? "rejected" : "reviewed"),
    );
    if (!reject) {
      await has(reviewer, "Only the preparer can run");
      rec("Reviewer cannot apply a change", !(await button(reviewer, "Run local simulation").count()));
    }
    await history(reviewer);
    await button(p, "Refresh snapshot").click();
    await button(p, ticket + " · " + approved.status).click();
  };
  const ticket = await propose("TEST-01", "Training fixture label");
  rec(
    "Review binds the exact material record",
    ticket.statement.source_sha256 === rows.rows[0].digest &&
      (await p.getByText(ticket.statement.source_sha256, { exact: true }).first().isVisible()),
  );
  await approve("TEST-01", ticket);
  await check(p, /Simulate a lost reply/).check();
  const timed = await clickFor(p, "Run local simulation", "/" + ticket.id + "/simulate");
  await button(p, "Check stored result").waitFor();
  rec(
    "Uncertain write offers reconciliation only",
    timed.status === "uncertain" && timed.readback === null && !(await button(p, "Run local simulation").count()),
  );
  await view(p, "uncertain", true);
  const resolved = await clickFor(p, "Check stored result", "/" + ticket.id + "/simulate");
  await has(p, "Read-back matched");
  rec(
    "Read-back resolves the same operation once",
    resolved.id === ticket.id &&
      resolved.readback === "Training fixture label" &&
      resolved.external_writes === 0 &&
      resolved.status === "applied",
  );
  await button(p, "Prepare reversal").click();
  const undo = await propose("TEST-02", "Training label holder", true);
  rec("Reversal binds to the prior change", undo.statement.prior_change === ticket.id);
  await approve("TEST-02", undo);
  const reverted = await clickFor(p, "Run local simulation", "/" + undo.id + "/simulate");
  await has(p, "Read-back matched");
  rec(
    "Second reviewed operation restores original value",
    reverted.readback === ticket.statement.old && reverted.id !== ticket.id && reverted.external_writes === 0,
  );
  await button(p, "New proposal").click();
  const refused = await propose("TEST-03", "Do not apply");
  await approve("TEST-03", refused, true);
  await has(p, "Do not apply");
  rec(
    "Rejected change is terminal",
    !(await button(p, "Run local simulation").count()) && !(await button(p, "Check stored result").count()),
  );
  const checked = (await req(p, "imports/" + pending.id)).data;
  rec(
    "Training leaves the published hash and rows intact",
    checked.snapshot_hash === first.snapshot_hash &&
      checked.simulation.proposals.length === 3 &&
      (await req(p, "imports/" + pending.id + "/rows")).data.rows[0].normalized.description === ticket.statement.old,
  );
  await history(p);

  await start("sap");
  const edited = ex.content.replace("Training label holder", "Updated training label");
  await field(p, /Cursor/).fill("next-page");
  await field(p, "File contents").fill(edited);
  const conflict = await preview();
  await has(p, "Same revision has different contents");
  rec(
    "Same revision conflicts are quarantined with their original identifiers",
    conflict.rejects[0]?.key === "000017" &&
      conflict.status === "blocked" &&
      (await req(p, "imports/" + pending.id)).data.active,
  );
  await view(p, "revision-held", true);
  await edit();
  rec("Correction returns to the exact conflicted text", (await field(p, "File contents").inputValue()) === edited);
  const corrected = edited.replace(/product,000017,0001,[^,]+,/, "product,000017,0002," + ex.as_of + ",");
  await field(p, "File contents").fill(corrected);
  const next = await preview();
  rec("New revision changes one row only", next.counts.unchanged === 4 && next.counts.accepted === 1);
  const later = await publish(next);
  rec("Revised snapshot has a different digest", later.snapshot_hash !== first.snapshot_hash && later.can_restore);
  const rebased = await propose("TEST-REBASE", "New revision rehearsal");
  rec(
    "Earlier training copy never replaces a revised source description",
    rebased.statement.old === "Updated training label" &&
      rebased.statement.revision === "0002" &&
      rebased.statement.source_sha256 !== ticket.statement.source_sha256,
  );
  await view(p, "new-revision", true);
  await check(p, /I checked the prior/).check();
  rec("Reason required even after rollback confirmation", await button(p, "Restore previous snapshot").isDisabled());
  await by(p, "Reason for rollback").fill("Independent control total to review");
  await check(p, /I checked the prior/).check();
  await clickFor(p, "Restore previous snapshot", "/" + next.id + "/restore");
  await has(p, "Restored the previous snapshot");
  const restored = (await req(p, "imports/" + pending.id)).data;
  rec(
    "Rollback restores the original exact hash and preserves the newer history",
    restored.snapshot_hash === first.snapshot_hash &&
      restored.active &&
      (await req(p, "imports/" + next.id)).data.status === "restored",
  );
  await history(p);
  const comparisons = {
    windchill: (s) => s.configured_items === 2 && s.parent_first.indexOf("parent") < s.parent_first.indexOf("insert"),
    teamcenter: (s) => s.dataset_digests["dataset-1"] === "b".repeat(64),
    mes: (s) => s.resources[0].free_min === 330 && s.resources[0].blocked_min === 150,
    sourcing: (s) =>
      s.comparable_terms && !s.award_authorized && s.offers.map((o) => o.total).join() === "97.50,105.00",
    quality: (s) => !s.release_authorized && s.held_lots.join() === "H-02",
  };
  for (const [code, evaluate] of Object.entries(comparisons)) {
    const fixture = await start(code);
    if (code === "windchill") {
      const without = JSON.parse(fixture.content).filter((line) => line.source_key !== "insert");
      await field(p, "File contents").fill(JSON.stringify(without));
      await p.getByRole("spinbutton", { name: /Expected rows/ }).fill("2");
      const blocked = await preview();
      rec(
        "Missing child holds the entire assembly even when row count agrees",
        !blocked.publishable &&
          blocked.rejects.some((r) => r.key === "line-1" && r.reason === "Missing critical BOM child"),
      );
      await edit();
      await button(p, "Clear fields").click();
      await button(p, "Keep draft").click();
      rec(
        "Keeping a draft preserves the rejected file and its practice warning",
        (await field(p, "File contents").inputValue()) === JSON.stringify(without) &&
          (await p.getByText("This draft is marked as fictional.").isVisible()),
      );
      await button(p, "Clear fields").click();
      await button(p, "Clear draft").click();
      rec(
        "Clearing removes the file, controls and practice flag but keeps the source",
        (await choose(p, /^Source/).inputValue()) === code &&
          !(await field(p, "File contents").inputValue()) &&
          !(await field(p, /Cursor/).inputValue()) &&
          !(await check(p, /This export includes/).isChecked()) &&
          !(await p.getByText("This draft is marked as fictional.").count()),
      );
      await attachExport(p, fixture);
      await has(p, "This draft is marked as fictional.");
    }
    const batch = await preview();
    if (code === "quality") {
      await has(p, "Inspection did not pass");
      const held = batch.summary.held_inspections[0];
      rec(
        "The failed inspection identifies its drawing, lot and plant",
        held.source_key === "report-02" &&
          held.site_id === "SITE-A" &&
          held.lot === "H-02" &&
          held.drawing === "B" &&
          held.characteristic === "length",
      );
    }
    if (!evaluate(batch.summary)) console.log(batch.summary);
    rec(code + " reconciliation matches known source facts", evaluate(batch.summary) && batch.publishable);
    await noClip(p, code === "teamcenter" ? 320 : code === "sourcing" ? 768 : 1440);
    await view(p, code, true);
    await publish(batch);
    await history(p);
  }
  await noClip(p, 320);
  await view(p, "history-mobile", true);
  await noClip(p, 1280);
  await view(p, "history", true);
  const reviewOriginal = async (page) => {
    await button(page, "Review SAP · " + first.digest.slice(0, 10)).click();
    await has(page, "Local simulation");
  };
  await reviewOriginal(p);
  await button(p, "New proposal").click();
  const delayed = await propose("TEST-04", "Training change awaiting read-back");
  await approve("TEST-04", delayed);
  await check(p, /Simulate a lost reply/).check();
  // Let the isolated server process the request, then drop the response at the browser.
  let stored;
  await p.route(
    "**/" + delayed.id + "/simulate**",
    async (route) => {
      const response = await route.fetch();
      stored = await response.json();
      await route.abort("connectionreset");
    },
    { times: 1 },
  );
  await button(p, "Run local simulation").click();
  await button(p, "Check ticket status").waitFor();
  rec(
    "A dropped response requires read-back before another attempt",
    stored?.status === "uncertain" && !(await button(p, "Run local simulation").count()),
  );
  await view(p, "lost-response", true);
  await button(p, "Check ticket status").click();
  await button(p, "Check stored result").waitFor();
  await button(p, "New proposal").click();
  await by(p, "Material key").fill("000017");
  await by(p, "Change ticket").fill("TEST-05");
  await by(p, "Proposed description").fill("Duplicate operation must be refused");
  await clickFor(p, "Propose local change", "/proposals", 409);
  await has(p, "Reconcile the earlier simulation ticket");
  rec(
    "Uncertain operation prevents another material change",
    (await req(p, "imports/" + pending.id)).data.simulation.proposals.length === 4,
  );
  await history(p);
  await start("sap");
  await field(p, /Cursor/).fill("Later export");
  const replacement = await preview();
  await publish(replacement);
  await history(p);
  await reviewOriginal(p);
  await button(p, "TEST-04 · uncertain").click();
  await button(p, "Check stored result").waitFor();
  rec(
    "A superseded historical file allows read-back only",
    !(await button(p, "New proposal").count()) && !(await button(p, "Run local simulation").count()),
  );
  const receipt = await clickFor(p, "Check stored result", "/" + delayed.id + "/simulate");
  await has(p, "Read-back matched");
  rec(
    "Stored value survived the next export without changing it",
    receipt.readback === delayed.statement.new &&
      (await req(p, "imports/" + replacement.id)).data.active &&
      !(await button(p, "Prepare reversal").count()),
  );
  await view(p, "historical-readback", true);
  await history(p);
  await start("sap");
  const lines = ex.content.trimEnd().split("\n");
  const extra = Array.from({ length: 95 }, (_, i) => lines[1].replaceAll("000017", String(200 + i).padStart(6, "0")));
  await field(p, /Cursor/).fill("ملف تدريب · " + "長い資料番号".repeat(18));
  await p.getByRole("spinbutton", { name: /Expected rows/ }).fill("100");
  await field(p, "File contents").fill([...lines, ...extra, extra[0]].join("\n"));
  const many = await preview();
  rec(
    "A hundred distinct records plus one duplicate reconcile",
    many.counts.duplicates === 1 && many.counts.received === 101 && many.publishable,
  );
  await button(p, "Next rows").click();
  await section(p, "Row 13 ·").waitFor();
  await choose(p, /Show rows/).selectOption("duplicate");
  await section(p, "Row 101 ·").waitFor();
  rec(
    "Filtering a later page resets the cursor and selects the right duplicate",
    !(await button(p, "Next rows").count()),
  );
  await noClip(p, 320, "rtl");
  await view(p, "long-name", true);
  await noClip(p, 1280);
  await button(p, "Import history").click();
  await button(p, "Older imports").click();
  await txt(p, "Page 2").waitFor();
  await button(p, "Newer imports").click();
  await txt(p, "Page 1").waitFor();
  const buttons = await p.getByRole("article").getByRole("button").allTextContents();
  rec(
    "Repeated cursors have distinct identifiers and multi-page history",
    buttons.length === 12 && new Set(buttons).size === buttons.length,
  );
  const viewer = await open(team.viewer);
  await viewer.goto(path);
  await has(viewer, "Administrator access required");
  rec(
    "Read-only roles receive no samples or history",
    (await req(viewer, "imports")).status === 403 &&
      (await req(viewer, "imports/samples/sap")).status === 403 &&
      !(await button(viewer, "New import").count()),
  );
  const outsider = await open(team.outside);
  await go(outsider);
  await has(outsider, "No imports yet");
  rec(
    "Another organization cannot reopen a known snapshot",
    (await req(outsider, "imports/" + first.id)).status === 404,
  );
});
