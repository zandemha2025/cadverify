import { checkWorkspace } from "./workspace-browser.mjs";
import { createHash } from "node:crypto";

await checkWorkspace(async (workspace) => {
  const { p, team, rec, fx, by, button, link, view, open, noClip, req, clickFor } = workspace;
  p.setDefaultTimeout(15000);
  const each = async (page, name, values) => {
    for (const [key, value] of Object.entries(values)) {
      const control = page
        .locator('form [name="' + name + key + '"]')
        .filter({ visible: true })
        .first();
      if ((await control.evaluate((e) => e.tagName)) === "SELECT") await control.selectOption(value);
      else await control.fill(value);
    }
  };
  const confirm = (page, name) => page.getByRole("checkbox", { name }).check();
  const date = (days) => new Date(Date.now() + days * 86400000);
  const checkPost = async (page, path, data, expected = 201) => {
    const response = await req(page, path, "POST", {
      command_id: crypto.randomUUID(),
      expected_version: 1,
      ...data,
    });
    if (response.status !== expected)
      console.log(path, response.status, response.data?.detail?.toString().slice(0, 120));
    rec("Fixture setup " + path.split("/").at(-1), response.status === expected);
    return response.data;
  };
  const frame = Buffer.from(fx.frame, "base64");
  const hash = createHash("sha256").update(frame).digest("hex");
  await p.goto("/app/check");
  await by(p, "Choose a CAD file to check").setInputFiles({
    name: "Frame.stl",
    mimeType: "model/stl",
    buffer: frame,
  });
  const [response] = await Promise.all([
    p.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/bodies"), { timeout: 85000 }),
    button(p, "Check it").click(),
  ]);
  const data = await response.json();
  rec("Four measured bodies in the original synthetic assembly", response.ok() && data.part_type.body_count === 4);
  await button(p, "Open result").click();
  await p
    .getByText(/Priced in steel by default/)
    .first()
    .waitFor();
  await view(p, "frame");
  await link(p, "Review uses").first().click();
  await link(p, "Register a use").click();
  await p.locator(".desk-warning").waitFor();
  await each(p, "", {
    part_number: "FRAME-17",
    revision: "E",
    iteration: "2",
    source: "Fixture library",
    evidence: "Workshop E2",
    units: "mm",
    lifecycle: "released",
    site: "Warehouse 44",
    occurrence: "10",
    program: "Service",
    duty: "Lab sample",
    variant: "left",
    quantity: "10",
    process: "weldment_fab",
    material: "steel",
    tolerance_class: "standard",
    grade: "A36",
    shop_process: "Shop method fixture",
    inspection_plan: "FAI",
  });
  const costs = {
    material: "10",
    cutting: "2",
    fit_up: "1",
    joining: "3",
    consumables: "1",
    finishing: "0",
    inspection_cost: "1",
    overhead: "2",
  };
  await each(p, "cost_", { ...costs, joining: "0" });
  await button(p, "Check worksheet").click();
  await p.getByText(/Only finishing and overhead/).waitFor();
  rec(
    "A zero joining allowance cannot earn a fabrication total",
    !(await p.locator('[name="breakdown"]').count()),
  );
  await each(p, "cost_", costs);
  await button(p, "Check worksheet").click();
  await p.getByText(/Declared total · USD 20/).waitFor();
  await confirm(p, /checked the total/);
  await confirm(p, /checked the source/);
  for (const width of [320, 390, 1320]) await noClip(p, width);
  await view(p, "approved-scope", true);
  const created = await clickFor(p, "Register use", "/usages", 201);
  rec(
    "Verified worksheet binds this assembly and lot",
    created.requirements.fabrication.assembly_sha256 === hash && created.requirements.fabrication.lot === 10,
  );
  const path = "usages/" + created.id;
  const seats = ["engineering", "quality", "purchasing"];
  for (const [name, action] of [
    ["owner", "release"],
    ...seats.flatMap((name) => [
      [name, "read"],
      [name, name],
    ]),
  ]) {
    await checkPost(p, path + "/grants", {
      user_id: team[name].id,
      action,
      reason: "Independent exercise",
      expires_at: date(8).toISOString(),
    });
  }
  const decision = await checkPost(p, path + "/decisions", { rerun: true });
  const peers = await Promise.all(seats.map((name) => open(team[name])));
  for (const [i, seat] of seats.entries())
    await checkPost(
      peers[i],
      path + "/decisions/" + decision.id + "/reviews",
      { seat, action: "approve", snapshot_hash: decision.snapshot_hash, reason: "Independent review" },
      200,
    );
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
  const reviewer = peers[2];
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
