import { checkWorkspace } from "./workspace-browser.mjs";
import { approvedUse } from "./approved-use.mjs";

await checkWorkspace(async (workspace) => {
  const { p, open, team, rec, req, link, clickFor, view, noClip } = workspace;
  const { field, put } = await approvedUse(workspace);
  p.setDefaultTimeout(12000);
  const ledger = "/app/decisions/evidence";
  const check = async (page, name) => page.getByRole("checkbox", { name }).check();
  await p.goto(ledger);
  await link(p, "Choose a decision").click();
  await link(p, "Add source line").click();
  await field(p, "kind").selectOption("quote");
  rec("A quote cannot supply shop measurements", (await p.locator('[name="unattended_minutes"]').count()) === 0);
  await field(p, "kind").selectOption("actual");
  rec(
    "Released job form can record observed production and lot counts",
    (await field(p, "run_minutes_good_unit").count()) === 1 && (await field(p, "quantity_received").count()) === 1,
  );
  await field(p, "unit").selectOption("each");
  const date = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
  const values = {
    reference: "مصنع-現場-007",
    supplier_group: "Fixture group",
    spec_revision: "S1",
    finish: "No finish",
    inspection: "Visual",
    terms: "Synthetic job",
    quoted_at: date(-3),
    valid_until: date(5),
    amount: "24.30",
    currency: "USD",
    quantity_quoted: "249",
    quantity_ordered: "250",
    quantity_received: "250",
    quantity_invoiced: "250",
    quantity_accepted: "245",
    permission_ref: "Synthetic only",
    drawing_sha256: "2".repeat(64),
    source_doc_sha256: "3".repeat(64),
    setup_minutes_batch: "60",
    run_minutes_good_unit: "3.25",
    yield_fraction: "0.98",
    unattended_minutes: "0",
    scrap_units: "5",
    secondary_minutes: "70",
    inspection_minutes: "10",
    labor_minutes: "311",
    delivered_days: "32",
  };
  await put(p, values);
  await check(p, /Private comparison/);
  await check(p, /I matched this line/);
  for (const width of [320, 390, 1360]) await noClip(p, width, width === 320 ? "rtl" : "ltr");
  await view(p, "job-fields", true);
  const preview = await clickFor(p, "Preview source line", "/imports/preview");
  rec("Dry run validated complete job scope", preview.counts.ready === 1);
  await check(p, /checked the counts/);
  const committed = await clickFor(p, "Import ready lines", "/imports/" + preview.id + "/commit");
  const id = committed.rows[0].evidence_id;
  const peer = await open(team.purchasing);
  await peer.goto(ledger + "?receipt=" + id);
  await field(peer, "decision").selectOption("accepted");
  await field(peer, "reason").fill("Independent synthetic exercise");
  await check(peer, /source, scope/);
  const accepted = await clickFor(peer, "Record decision", "/register/" + id + "/review");
  rec(
    "Supplier scope and full observations persisted under independent approval",
    accepted.eligible && accepted.measurements?.unattended_minutes === "0",
  );
  const report = (await req(p, "supplier-evidence/report")).data;
  const [lot] = report.lots;
  rec(
    "Real engine cycle time enters comparison without inferring a yield",
    report.metrics.run_minutes_good_unit.count === 1 &&
      report.metrics.yield_fraction.count === 0 &&
      report.missing_predictions.yield_fraction === 1,
  );
  rec(
    "Observed timing stays separate from blinded evidence",
    !report.validated && lot.timing === "source_before_estimate" && lot.difference && !lot.fully_reconciled,
  );
  await p.goto(ledger + "?tab=report");
  await p.getByRole("heading", { name: /Run minutes.*1 matched/ }).waitFor();
  rec(
    "Missing delivered cost stays separate from a measured zero",
    report.actual_count === 1 &&
      report.missing_observations.delivered_unit_usd === 1 &&
      !Object.hasOwn(report.missing_observations, "unattended_minutes") &&
      report.missing_predictions.unattended_minutes === 1,
  );
  await p.getByRole("heading", { name: "Missing job observations" }).waitFor();
  await p.getByText("Inspect matched and missing values", { exact: true }).press("Enter");
  await p.getByText("Missing from the job record · Delivered cost per piece (USD)", { exact: true }).waitFor();
  rec(
    "Job detail identifies both the original source and the estimate",
    lot.decision_id === accepted.decision_id &&
      lot.snapshot_hash === accepted.snapshot_hash &&
      lot.source_doc_sha256 === values.source_doc_sha256 &&
      (await p.getByText(lot.source_doc_sha256, { exact: true }).count()) > 0,
  );
  await p.getByText("Source before estimate", { exact: true }).first().waitFor();
  for (const width of [320, 390, 1360]) await noClip(p, width, width === 320 ? "rtl" : "ltr");
  await view(p, "job-comparison", true);
  await noClip(p, 390);
  await p.getByText("Missing from the job record", { exact: false }).scrollIntoViewIfNeeded();
  await view(p, "job-identity-390");
});
