import { checkWorkspace } from "./workspace-browser.mjs";
import { approvedUse } from "./approved-use.mjs";
import { createHash } from "node:crypto";
import fs from "node:fs";

await checkWorkspace(async (workspace) => {
  const { p, team, rec, open, button, link, txt, view, req, clickFor, noClip } = workspace;
  const { approved: a, field, put } = await approvedUse(workspace);
  const ledger = "/app/decisions/evidence";
  const api = "supplier-evidence";
  const date = (offset = 0) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  const head = (page, name) => page.getByRole("heading", { name, exact: true });
  const choose = async (page, name, v) => field(page, name).selectOption(v);
  const check = async (page, name) => page.getByRole("checkbox", { name }).check();
  const label = (page, name) => page.getByRole("textbox", { name, exact: true });
  const read = async (page, outcome) => {
    await head(page, "Source receipt").waitFor();
    await page.locator(".desk-badge").filter({ hasText: outcome }).first().waitFor();
  };
  const approve = async (page, receipt, decision, reason) => {
    await choose(page, "decision", decision);
    await field(page, "reason").fill(reason);
    await check(page, /source, scope/);
    const r = await clickFor(page, "Record decision", "/register/" + receipt + "/review");
    rec("Independent receipt event " + decision, r.status === decision && r.review_history.at(-1).reason === reason);
    return r;
  };
  p.setDefaultTimeout(20000);
  await p.goto(ledger);
  await head(p, "No source lines in your scope").waitFor();
  await view(p, "empty-register");
  await link(p, "Choose a decision").click();
  await link(p, "Add source line").click();
  await head(p, "Source line").waitFor();
  rec("Adding one line starts in test mode", (await field(p, "kind").inputValue()) === "test");
  const price = await field(p, "amount").inputValue();
  rec("No fake price inserted", price === "");
  await choose(p, "kind", "actual");
  const reference = "Demonstration-工場-٠٢";
  const terms = {
    reference,
    supplier_group: "Fixture manufacturer",
    spec_revision: "S1",
    finish: "No finish",
    inspection: "Visual",
    quoted_at: date(-1),
    valid_until: date(5),
    amount: "95.550000",
    currency: "CAD",
    quantity_accepted: "249",
    terms: "Factory actual",
    permission_ref: "Synthetic proof only",
  };
  await put(p, terms);
  await put(p, { usd_rate: "0.75", rate_source: "Invented · 日次 رسوم", rate_date: date(-90) });
  await choose(p, "unit", "each");
  const hashes = {};
  for (const [name, control] of [
    ["Drawing", "drawing_sha256"],
    ["Source document", "source_doc_sha256"],
  ]) {
    const bytes = Buffer.from("PRIVATE SOURCE BYTES FOR " + control);
    hashes[control] = createHash("sha256").update(bytes).digest("hex");
    await p
      .getByLabel(name + " file", { exact: true })
      .setInputFiles({ name: "synthetic.txt", mimeType: "text/plain", buffer: bytes });
    await p.waitForFunction(({ control, hex }) => document.querySelector('[name="' + control + '"]').value === hex, {
      control,
      hex: hashes[control],
    });
    rec(name + " local fingerprint", (await field(p, control).inputValue()) === hashes[control]);
  }
  for (const key of [/Private comparison/, /^Planning$/, /Private calibration study/, /I matched this line/])
    await check(p, key);
  await button(p, "Preview source line").click();
  await txt(p, /Use a rate that covers/).waitFor();
  rec("An expired daily rate cannot preview", !(await head(p, "Check staged rows").count()));
  await field(p, "rate_through").fill(date(-1));
  for (const width of [320, 390, 768, 1280, 1440])
    for (const direction of ["ltr", "rtl"]) await noClip(p, width, direction);
  await noClip(p, 1280);
  await view(p, "actual-form", true);
  const submitted = p.waitForRequest((r) => new URL(r.url()).pathname.endsWith("/imports/preview"));
  const draft = await clickFor(p, "Preview source line", "/imports/preview");
  const request = (await submitted).postData();
  const line = JSON.parse(request).rows[0];
  rec("Explicit exchange period preserved", line.fx.as_of === date(-90) && line.fx.valid_through === date(-1));
  rec(
    "Only the two local hashes were submitted",
    !request.includes("PRIVATE SOURCE") &&
      !request.includes("synthetic.txt") &&
      Object.entries(hashes).every(([k, v]) => line[k] === v),
  );
  rec(
    "Exact approved use bound",
    line.snapshot_hash === a.decision.snapshot_hash &&
      line.usage_id === a.id &&
      line.cad_sha256 === a.mesh_hash &&
      line.quantity === 250 &&
      line.revision === "B",
  );
  rec(
    "No data admitted on preview",
    draft.counts.ready === 1 && (await req(p, api + "/register")).data.records.length === 0,
  );
  await view(p, "staged-line", true);
  await check(p, /checked the counts/);
  const commit = await clickFor(p, "Import ready lines", "/imports/" + draft.id + "/commit");
  const id = commit.rows[0].evidence_id;
  rec("Commit stores exactly one", id && commit.counts.imported === 1);
  await link(p, "Open receipt").click();
  await read(p, "Pending");
  rec("Uploader cannot self-approve", !(await p.locator("select[name=decision] option[value=accepted]").count()));
  const reviewer = await open(team.purchasing, 390, 840);
  const url = ledger + "?receipt=" + id;
  await reviewer.goto(url);
  await read(reviewer, "Pending");
  const result = await approve(reviewer, id, "accepted", "Reviewed demonstration inputs, no external claim.");
  rec(
    "No fabricated delivered total",
    result.eligible &&
      result.all_in_usd === null &&
      Math.abs(Number(result.price) - (95.55 * 250 * 0.75) / 249) < 0.000001,
  );
  await read(reviewer, "Accepted");
  await txt(reviewer, "Invented · 日次 رسوم").waitFor();
  await noClip(reviewer, 320, "rtl");
  await noClip(reviewer, 390);
  await view(reviewer, "reviewed-actual", true);
  await p.goto(ledger + "?tab=report");
  await head(p, "Actual · 1 matched").waitFor();
  const selected = (await req(p, api + "/report")).data;
  rec(
    "A price without job measurements records all missing fields",
    selected.actual_count === 1 &&
      selected.missing_observations.delivered_unit_usd === 1 &&
      selected.missing_observations.run_minutes_good_unit === 1 &&
      selected.missing_observations.yield_fraction === 1,
  );
  await head(p, "Missing job observations").waitFor();
  await view(p, "private-report", true);
  const stranger = await open(team.outside);
  await stranger.goto(url);
  await head(stranger, "Receipt unavailable").waitFor();
  rec(
    "Other organization cannot see amount or supplier",
    !/(95.55|Fixture manufacturer)/.test(await stranger.locator(".desk").innerText()),
  );
  const study = ledger + "?tab=studies";
  await p.goto(study);
  await p.locator('input[name="reason"]').first().waitFor();
  await check(p, /Demonstration-/);
  await field(p, "reason").fill("Private arithmetic check with generated costs only.");
  const fit = await clickFor(p, "Calculate private factor", "/fits");
  rec(
    "Single-design study has no production effect",
    fit.independent_cad_count === 1 && !fit.production_active && !fit.validated && fit.status === "pending",
  );
  await reviewer.goto(study);
  await reviewer.getByRole("combobox", { name: "Study decision" }).selectOption("approve");
  await field(reviewer, "reason").fill("Reran the synthetic calculation.");
  const accepted = await clickFor(reviewer, "Record study review", "/fits/" + fit.id + "/review");
  rec(
    "Independent approval preserves the private limit",
    accepted.status === "approved" && !accepted.production_active,
  );
  await p.reload();
  await p.locator(".desk-badge").filter({ hasText: "Approved" }).waitFor();
  const history = (page) => page.getByText("Study review history", { exact: true });
  await history(p).press("Enter");
  await txt(p, "Private calculation approved").waitFor();
  rec("Approval has a saved reviewer and time", accepted.history.length === 1 &&
    accepted.history[0].actor === accepted.reviewed_by && !!accepted.history[0].at);
  await view(p, "reviewed-study");
  await p.goto(url);
  await read(p, "Accepted");
  const withdrawal = await approve(p, id, "withdrawn", "Fixture consent withdrawn.");
  rec("Withdrawn receipt excluded", !withdrawal.eligible && withdrawal.exclusions.includes("withdrawn"));
  await reviewer.goto(study);
  await txt(reviewer, "Quarantined").first().waitFor();
  await reviewer.getByText("A source is no longer eligible.", { exact: false }).waitFor();
  await noClip(reviewer, 390);
  await reviewer.getByText("A source is no longer eligible.", { exact: false }).scrollIntoViewIfNeeded();
  await view(reviewer, "withdrawn-study-390");
  await view(reviewer, "quarantined", true);
  rec("Factor withheld from browser", !(await reviewer.locator(".desk").innerText()).includes(String(fit.factor)));
  const held = (await req(reviewer, api + "/fits/" + fit.id)).data;
  rec(
    "Withdrawn observations stay out of recalculation",
    held.inputs.length === 0 && !(await reviewer.locator("summary").filter({ hasText: "Recompute from" }).count()),
  );
  await reviewer.getByRole("combobox", { name: "Study decision" }).selectOption("rollback");
  await field(reviewer, "reason").fill("Remove study after withdrawal.");
  const rolled = await clickFor(reviewer, "Record study review", "/fits/" + fit.id + "/review");
  rec(
    "Withdrawal survives rollback",
    rolled.status === "rolled_back" &&
      !rolled.production_active &&
      rolled.factor === null &&
      !rolled.inputs.length,
  );
  await reviewer.reload();
  await history(reviewer).press("Enter");
  await txt(reviewer, "Private calculation rolled back").waitFor();
  rec(
    "History retains approval and rollback without the former prices",
    rolled.history.length === 2 &&
      rolled.history[1].decision === "rollback" &&
      (await txt(reviewer, "Private calculation approved").isVisible()) &&
      !(await reviewer.locator(".desk").innerText()).includes(String(fit.factor)),
  );
  await noClip(reviewer, 320, "rtl");
  await noClip(reviewer, 390);
  await txt(reviewer, "Private calculation rolled back").scrollIntoViewIfNeeded();
  await view(reviewer, "rolled-back-390");
  await p.goto(ledger + "?tab=report");
  await p.getByText("No comparable observations. Accuracy is unknown.", { exact: true }).waitFor();
  rec("Comparison no longer visible", (await req(p, api + "/report")).data.metrics.actual.count === 0);
  await txt(p, "Inspect 1 excluded line").press("Enter");
  const trace = link(p, id);
  await trace.waitFor();
  const excluded = (await req(p, api + "/report")).data;
  rec(
    "Exclusions link to the withdrawn receipt without returning its price",
    excluded.exclusion_rows[0].id === id &&
      excluded.exclusion_rows[0].reasons.includes("withdrawn") &&
      !JSON.stringify(excluded).includes("95.55") &&
      (await trace.getAttribute("href")).includes(id),
  );
  await view(p, "comparison-withdrawn", true);
  await noClip(p, 390);
  await trace.scrollIntoViewIfNeeded();
  await view(p, "excluded-line-390");
  await trace.press("Enter");
  await read(p, "Withdrawn");
  await noClip(p, 1280);
  await p.goto(ledger + "?tab=file");
  const download = async (name) => {
    const [item] = await Promise.all([p.waitForEvent("download"), button(p, name).click()]);
    const bytes = fs.readFileSync(await item.path(), "utf8");
    await item.delete();
    return bytes;
  };
  const template = (await download("Download CSV template")).trim().split(",");
  const schema = JSON.parse(await download("Download field definitions"));
  rec("Template matches real accepted schema", Object.keys(schema.properties).join(",") === template.join(","));
  const stringify = (obj) =>
    template
      .map((k) => {
        const v = Array.isArray(obj[k]) ? obj[k].join("|") : k === "fx" ? JSON.stringify(obj[k]) : obj[k];
        return v == null ? "" : '"' + String(v).replaceAll('"', '""') + '"';
      })
      .join(",");
  const fixture = { ...line, kind: "test", reference: "Test line, exact digits 0006", purposes: ["comparison"] };
  const csvFile = [
    template.join(","),
    stringify(fixture),
    stringify(fixture),
    stringify({ ...fixture, currency: "", reference: "No currency" }),
    stringify({ ...fixture, amount: "0.01" }),
  ].join("\r\n");
  await field(p, "file").setInputFiles({ name: "private.csv", mimeType: "text/csv", buffer: Buffer.from(csvFile) });
  await check(p, /permission to stage/);
  const stage = await clickFor(p, "Preview file", "/imports/csv");
  rec(
    "Separate good, duplicate, missing-currency and conflicting lines",
    stage.rows.map((r) => r.status).join(",") === "ready,duplicate,rejected,conflict",
  );
  await head(p, "Check staged rows").waitFor();
  await noClip(p, 320);
  await view(p, "rejected-lines", true);
  await check(p, /checked the counts/);
  const saved = await clickFor(p, "Import ready lines", "/imports/" + stage.id + "/commit");
  rec("Only the valid test row stored", saved.counts.imported === 1);
  const again = await req(p, api + "/imports/" + stage.id + "/commit", "POST", {});
  rec("Replay returns the same source line", again.data.rows[0].evidence_id === saved.rows[0].evidence_id);
  await link(p, "Open receipt").click();
  await txt(p, "Test data cannot be approved.").waitFor();
  const list = (await req(p, api + "/register")).data.records;
  rec("Test and withdrawn rows stay excluded", list.length === 2 && list.every((r) => !r.eligible));
  rec(
    "Register contains no uploaded document bytes",
    !JSON.stringify(list).includes("PRIVATE SOURCE") && !JSON.stringify(list).includes("synthetic.txt"),
  );
  await p.goto(ledger + "?tab=impact");
  await head(p, "Prior cost decisions").waitFor();
  await view(p, "lineage", true);
  await reviewer.goto(ledger + "?tab=impact");
  rec("Non-admin cannot enter prior-decisions admin", (await req(reviewer, api + "/impact")).status === 403);
});
