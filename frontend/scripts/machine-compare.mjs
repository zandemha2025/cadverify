// Only called against the disposable conversion workspace after all unowned prices are checked.
import assert from "node:assert/strict";
import { expectedUnit } from "./first-cost.mjs";

const mill = "Haas VF-2";
const button = (scope, name) => scope.getByRole("button", { name, exact: true });

export function checkComparison({ quantity, before, now, rows, machine, note }) {
  function quote(list) {
    const matching = list.filter(e => e.quantity === quantity && e.process === "cnc_3axis");
    assert.equal(matching.length, 1);
    return matching[0];
  }
  const a = quote(before);
  const b = quote(now);
  assert.equal(a.material, b.material);
  assert.notEqual(a.owned_in_house, true);
  assert.equal(b.owned_in_house, true);
  assert(b.unit_cost_usd > 0 && b.unit_cost_usd < a.unit_cost_usd);
  function expect(label, prior, current) {
    assert.deepEqual(rows.filter(row => row[0] === label), [[label, prior, current]]);
  }
  expect("Where it’s made", "Outside", mill);
  expect("3-axis milling, each", expectedUnit(a.unit_cost_usd), expectedUnit(b.unit_cost_usd));
  for (const [label, key] of [["Machine time", "machine_cost"], ["Labor", "labor_cost"]]) {
    const driver = e => expectedUnit(e.drivers.find(d => d.name === key)?.value);
    expect(label, driver(a), driver(b));
  }
  assert.equal(machine, expectedUnit(b.unit_cost_usd));
  assert(note.startsWith("Each part costs " + expectedUnit(a.unit_cost_usd - b.unit_cost_usd) + " less."));
  return b.unit_cost_usd;
}

export async function checkMachineChange({ page, base, metal, proof, frame, fits }) {
  assert.equal(process.env.GITHUB_ACTIONS, "true");
  assert.equal(base, "http://localhost:3000");
  assert.equal(new URL(process.env.DATABASE_URL).hostname, "localhost");
  assert.equal(new URL(page.url()).origin, base);

  proof.current = "Add one machine to the retained aluminum part";
  const part = "/app/part/" + metal.hash;
  const recheck = base + "/api/proxy/parts/" + metal.hash + "/recheck";
  const starting = new URLSearchParams({ record: metal.id, lens: "make", qty: "100", shop: "add" });
  await page.setViewportSize({ width: 1280, height: 900 });
  const response = await page.goto(base + part + "?" + starting, { waitUntil: "domcontentloaded" });
  assert.equal(response.status(), 200);
  await page.locator("a.src.s-file").filter({ hasText: "Review uses" }).waitFor({ state: "attached" });
  const dialog = page.getByRole("dialog", { name: "Make it about your shop" });
  const find = dialog.getByRole("searchbox", { name: "Find your machines" });
  await find.fill(mill);
  const choice = dialog.locator("button.co").filter({ has: page.getByText(mill, { exact: true }) });
  await choice.click();
  const materials = dialog.getByRole("group", { name: "Materials the " + mill + " cuts" });
  await materials.getByRole("button", { name: "Aluminum", pressed: true }).waitFor();
  await fits();
  await frame("machine-add-1280");

  // Save once. Suppress the first answer without posting a recheck to the server.
  proof.current = "A missing recheck receipt keeps the old record and offers a retry";
  const inventory = base + "/api/proxy/machine-inventory";
  const writes = [];
  page.on("request", r => {
    if (r.method() === "POST" && r.url() === inventory) writes.push("add");
  });
  await page.route(recheck + "**", route => route.fulfill({ json: { saved: null } }), { times: 1 });
  const [created] = await Promise.all([
    page.waitForResponse(r => r.url() === inventory && r.request().method() === "POST"),
    button(dialog, "Re-check this part").click(),
  ]);
  assert(created.ok());
  const failed = page.locator("aside.nb-aha").filter({ has: page.getByRole("alert") });
  await failed.getByRole("alert").filter({ hasText: "confirm a saved price" }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("record"), metal.id);
  await frame("machine-missing-1280");

  proof.current = "Retry the retained part on the saved mill without another upload or check";
  const [priced] = await Promise.all([
    page.waitForResponse(r => r.url().startsWith(recheck + "?") && r.request().method() === "POST", { timeout: 90_000 }),
    button(failed, "Re-check again").click(),
  ]);
  assert(priced.ok());
  const query = new URL(priced.url()).searchParams;
  assert.equal(query.get("material_class"), "aluminum");
  assert.deepEqual(query.getAll("owned_processes"), ["cnc_3axis"]);
  let report = await priced.json();
  await page.waitForURL(u => u.origin === base && u.pathname === part && u.searchParams.has("record") &&
    u.searchParams.get("record") !== metal.id, { timeout: 90_000 });
  if (priced.status() === 202) {
    const job = await page.context().request.get(base + "/api/proxy/checks/" + encodeURIComponent(report.check_id));
    assert.equal(job.status(), 200);
    report = (await job.json()).result;
  }
  const id = report.saved?.id;
  assert(id && id !== metal.id);
  assert.equal(new URL(page.url()).searchParams.get("record"), id);
  assert.equal(report.recheck.source, "kept");
  assert.equal(report.recheck.mesh_hash, metal.hash);
  assert.equal(report.recheck.checks_used, 0);
  const saved = await page.context().request.get(base + "/api/proxy/cost-decisions/" + encodeURIComponent(id));
  assert.equal(saved.status(), 200);
  const record = await saved.json();
  assert.equal(record.id, id);
  assert.equal(record.mesh_hash, metal.hash);
  assert.equal(record.is_public, false);
  assert.equal(record.result.material_class, "aluminum");
  assert.deepEqual(record.result.estimates, report.estimates);
  assert.equal(record.result.verification.inventory_declared, true);
  const fit = record.result.verification.per_route.cnc_3axis;
  assert.equal(fit.best_machine, mill);
  assert(fit.machines_evaluated > 0);
  const sheet = page.locator('aside.nb-aha[aria-label="The answer"]');
  const toggle = sheet.getByRole("group", { name: "Compare" });
  const sizes = sheet.getByRole("group", { name: "Quantity" });
  const machine = sheet.locator("button.mr").filter({ hasText: mill });
  const evidence = [];
  for (const [width, quantity] of [[1280, 100], [320, 10000], [390, 100]]) {
    proof.current = "Compare the saved machine and outside prices at " + quantity + " on " + width;
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 780 });
    const size = quantity.toLocaleString("en-US");
    await button(sizes, size).click();
    await sizes.getByRole("button", { name: size, exact: true, pressed: true }).waitFor();
    await button(toggle, "Before").click();
    await sheet.getByText("First check", { exact: true }).waitFor();
    await machine.waitFor({ state: "hidden" });
    await frame("machine-before-" + width);
    await button(toggle, "Now").click();
    await machine.waitFor();
    await sheet.locator(".nb-cmp").scrollIntoViewIfNeeded();
    await fits();
    await frame("machine-now-" + width);
    const rows = await sheet.locator(".nb-cmp .cr:not(.hd)").evaluateAll(list =>
      list.map(row => [".k", ".b.num", ".a.num"].map(key => row.querySelector(key).firstChild.textContent.trim())));
    const each = checkComparison({ quantity, rows, machine: await machine.locator(".c.num").innerText(),
      note: await sheet.locator(".nb-fine").innerText(), before: metal.estimates, now: record.result.estimates });
    evidence.push({ width, quantity, each });
  }

  proof.current = "Leave the comparison and reopen the same private result";
  await button(sheet, "Next steps").click();
  await button(sheet, "Back to the answer").click();
  await button(sheet, "Decide").click();
  await sheet.waitFor({ state: "hidden" });
  await page.waitForURL(u => u.pathname === part && u.searchParams.get("lens") === "decide" && u.searchParams.get("record") === id);
  const [reopened] = await Promise.all([
    page.waitForResponse(base + "/api/proxy/cost-decisions/" + id),
    page.reload({ waitUntil: "domcontentloaded" }),
  ]);
  assert.equal(reopened.status(), 200);
  await page.getByRole("navigation", { name: "Questions about this part" }).getByRole("button", { name: /^Decision/ }).waitFor();
  assert.deepEqual(new URL(page.url()).searchParams.getAll("record"), [id]);
  assert.equal(await page.locator("aside.nb-aha").count(), 0);
  assert.deepEqual(writes, ["add"]);
  await fits();
  await frame("machine-decision-390");
  proof.checks.push({ name: proof.current, machineComparisons: evidence, missingReceiptKeptOriginal: true,
    checksUsed: report.recheck.checks_used, savedMachines: writes.length, samePart: true, reopened: true });
}
