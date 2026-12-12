import { approvedUse } from "./approved-use.mjs";
import { checkWorkspace } from "./workspace-browser.mjs";

// Two admins in separate signed browser sessions. No vendor traffic or email.
await checkWorkspace(async (workspace) => {
  const { p, team, open, rec, req, clickFor, button, section, view, noClip } = workspace;
  const { approved } = await approvedUse(workspace);
  p.setDefaultTimeout(12000);
  const reviewer = await open(team.deputy, 390, 844);
  for (const action of ["read", "write", "quality"]) {
    const result = await req(p, "usages/" + approved.id + "/grants", "POST", {
      action,
      user_id: team.deputy.id,
      command_id: crypto.randomUUID(),
      expected_version: 1,
      reason: "Local independent quality review",
      expires_at: new Date(Date.now() + 86400000).toISOString(),
    });
    rec("Deputy receives scoped " + action, result.status === 201);
  }
  const path = "/app/decisions/imports";
  const stage = async (source, corrected = false) => {
    await p.goto(path);
    await button(p, "New import").click();
    await p.getByRole("combobox", { name: /^Source/ }).selectOption(source);
    const example = await clickFor(p, "Load example", "/samples/" + source, 200, "GET");
    await p.getByText("This example uses fictional records", { exact: false }).first().waitFor();
    const [header, ...lines] = example.content.trimEnd().split("\n");
    const rows = lines.map((line) => {
      // This local CSV sample contains no quoted fields.
      const fields = line.split(",");
      const record = Object.fromEntries(header.split(",").map((k, index) => [k, fields[index]]));
      const change =
        corrected && record.disposition === "fail"
          ? { revision: "0002", event_time: example.as_of, first_article: "pass", disposition: "pass" }
          : {};
      return {
        ...record,
        usage_id: approved.id,
        usage_version: "1",
        site_id: approved.site,
        drawing: approved.design.revision,
        part_id: approved.design.part_number,
        ...change,
      };
    });
    await p.getByRole("combobox", { name: /^Format/ }).selectOption("json");
    await p.getByRole("textbox", { name: /Allowed facilities/ }).fill(approved.site);
    await p.getByRole("textbox", { name: "File contents" }).fill(JSON.stringify(rows));
    const draft = await clickFor(p, "Preview import", "/imports/preview", 201);
    await section(p, "Linked planning records").click();
    const batch = (await req(p, "imports/" + draft.id)).data;
    const linked = batch.lineage[approved.id];
    rec(
      "Source scope binds all " + source + " lines",
      linked.linked_rows === rows.length && batch.linked_usages === 1,
    );
    await p.getByText(linked.snapshot_hash, { exact: true }).first().waitFor();
    if (source === "sap") {
      await noClip(p, 320, "rtl");
      await noClip(p, 1280);
      await view(p, "linked-orders", true);
    }
    if (source === "quality" && !corrected) {
      rec("Held lot stays on the linked plant", batch.summary.held_inspections[0].site_id === approved.site);
      await view(p, "linked-quality", true);
    }
    return batch;
  };
  const publish = async (page, draft) => {
    await page.getByRole("checkbox", { name: /I checked the source/ }).check();
    await clickFor(page, "Publish snapshot", "/" + draft.id + "/publish");
    await page
      .getByText(/Published in ScaleCAD/)
      .first()
      .waitFor();
  };
  const sap = await stage("sap");
  await publish(p, sap);
  const plan = "/app/decisions/planning?example=spares&usage=" + approved.id;
  const run = async (sourceTab = false) => {
    await p.goto(plan);
    const result = await clickFor(p, "Run scenario", "/planning/preview");
    await button(p, sourceTab ? "Sources" : "Finance")
      .first()
      .click();
    if (!sourceTab) await section(p, "Realized savings").click();
    await p.getByText("Evidence for this version", { exact: true }).first().waitFor();
    return result;
  };
  const preview = await run();
  const purchases = preview.evidence.sources.find((s) => s.source === "sap");
  rec(
    "The scoped receipt balance reaches planning",
    purchases?.purchasing?.[0]?.received === "4" &&
      purchases.purchasing[0].outstanding === "6" &&
      purchases.snapshot_hash === sap.lineage[approved.id].snapshot_hash,
  );
  await p
    .getByText(/4 EA received/)
    .first()
    .scrollIntoViewIfNeeded();
  await noClip(p, 390);
  await noClip(p, 1280);
  await view(p, "received");
  const saved = await clickFor(p, "Save scenario", "/planning/scenarios", 201);
  await p.waitForURL("**?scenario=" + saved.id + "&version=1");
  const failed = await stage("quality");
  await publish(p, failed);
  await p.goto("/app/decisions/planning?scenario=" + saved.id);
  await p
    .getByText(/On hold · Quality\. Resolve the source issue before recording a review\./)
    .first()
    .waitFor();
  const blocked = (await req(p, "planning/scenarios/" + saved.id)).data;
  rec("Linked failure makes the previous scenario stale", blocked.stale && blocked.held_sources.join() === "quality");
  const held = await run(true);
  rec(
    "Only the quality source carries the hold",
    held.evidence.sources
      .filter((s) => s.held)
      .map((s) => s.source)
      .join() === "quality" && held.report.blockers.some((b) => b.code === "source"),
  );
  await p
    .getByText(/Quality · On hold/)
    .first()
    .scrollIntoViewIfNeeded();
  await view(p, "inspection-hold");
  const corrected = await stage("quality", true);
  await p.getByText(/different administrator with quality authority/).waitFor();
  rec(
    "Correction cannot be self-published",
    corrected.independent_quality_review && !(await button(p, "Publish snapshot").count()),
  );
  await reviewer.goto(path);
  await reviewer.getByRole("button", { name: new RegExp(corrected.digest.slice(0, 10)) }).click();
  await noClip(reviewer, 390);
  await view(reviewer, "independent-correction", true);
  await publish(reviewer, corrected);
  const again = await run(true);
  rec(
    "Fresh quality review lifts the import hold only",
    !again.evidence.sources.some((s) => s.held) &&
      again.report.blockers.every((b) => b.code !== "source") &&
      again.synthetic &&
      again.report.status === "hold",
  );
  const old = (await req(p, "planning/scenarios/" + saved.id)).data;
  rec("Old scenario cannot inherit the reviewed correction", old.stale && !old.evidence.sources.length);
  await p
    .getByText(/4 EA received/)
    .first()
    .scrollIntoViewIfNeeded();
  await view(p, "reviewed");
});
