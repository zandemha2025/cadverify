import { createHash } from "node:crypto";

export async function approvedAssembly(workspace) {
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
  return { created, hash, costs, reviewer: peers[2], each, confirm, date };
}
