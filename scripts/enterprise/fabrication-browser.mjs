import { checkWorkspace } from "./workspace-browser.mjs";
import { approvedAssembly } from "./approved-assembly.mjs";

await checkWorkspace(async (workspace) => {
  const { p, rec, link, view, req, clickFor } = workspace;
  const { created, hash, costs, reviewer, each, confirm, date } = await approvedAssembly(workspace);
  await p.goto("/app/decisions?usage=" + created.id);
  await link(p, "Record price evidence").click();
  await each(p, "", {
    kind: "actual",
    reference: "A36-٠٤",
    supplier_group: "Synthetic shop",
    spec_revision: "E",
    finish: "No finish",
    inspection: "FAI",
    quoted_at: date(-1).toISOString().slice(0, 10),
    valid_until: date(5).toISOString().slice(0, 10),
    amount: "21",
    unit: "each",
    currency: "USD",
    terms: "Fixture only",
    quantity_accepted: "10",
    permission_ref: "Demonstration only",
    drawing_sha256: "a".repeat(64),
    source_doc_sha256: "b".repeat(64),
  });
  await each(p, "job_", { ...costs, material: "11" });
  await confirm(p, /Private comparison/);
  await confirm(p, /I matched this line/);
  const draft = await clickFor(p, "Preview source line", "/imports/preview");
  rec("One actual fabrication line with independently observed costs", draft.counts.ready === 1);
  await confirm(p, /checked the counts/);
  const committed = await clickFor(p, "Import ready lines", "/imports/" + draft.id + "/commit");
  const id = committed.rows[0].evidence_id;
  await reviewer.goto("/app/decisions/evidence?receipt=" + id);
  await reviewer.getByRole("heading", { name: "Fabrication source per assembly" }).waitFor();
  rec(
    "Reviewer can inspect this assembly and its operation breakdown before approving",
    await reviewer.getByRole("heading", { name: "Fabrication source per assembly" }).isVisible(),
  );
  await each(reviewer, "", { decision: "accepted", reason: "Checked fabrication scope" });
  await confirm(reviewer, /source, scope/);
  const approved = await clickFor(reviewer, "Record decision", "/register/" + id + "/review");
  rec(
    "One approved assembly source revision preserved",
    approved.eligible &&
      approved.weldment.assembly_sha256 === hash &&
      approved.weldment.material === "11" &&
      approved.cad_sha256 === hash &&
      approved.revision === "E",
  );
  const report = (await req(p, "supplier-evidence/report")).data;
  rec(
    "USD 21 actual versus USD 20 worksheet remains a private comparison",
    !report.validated &&
      report.metrics.actual.count === 1 &&
      Math.abs(report.metrics.actual.signed_bias + 1 / 21) < 1e-8,
  );
  rec(
    "Measured material stays separate from the declared worksheet",
    report.lots[0].basis === "buyer_declared_usd_per_assembly" &&
      Math.abs(report.metrics.assembly_material_usd.signed_bias + 1 / 11) < 1e-8,
  );
  await view(reviewer, "reviewed-assembly", true);
});
