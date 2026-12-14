// Record only the disposable GitHub app and the procedural part in tour-part.py.
// The browser drives the actual checker and its viewer. No substitute prices or screens.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { disposable } from "./workspace-privacy.mjs";
import { checkWorkshop } from "./check-workshop.mjs";
import { finishedEstimate } from "./first-cost.mjs";
import { printingCosts, quantityViews } from "../src/lib/site/product-demo.ts";

const base = "http://localhost:3000";
const out = new URL("../../.gstack/qa-reports/website-redesign/tour/", import.meta.url);
const root = fileURLToPath(new URL("../../", import.meta.url));
const commit = process.env.GITHUB_SHA;
assert(disposable(process.env), "Requires the isolated conversion job");
await mkdir(out, { recursive: true });
const tour = { commit, frames: [], results: [], passed: false };
const buffer = execFileSync("backend/.venv/bin/python", ["-B", "frontend/scripts/tour-part.py"], {
  cwd: root, maxBuffer: 8 * 1024 ** 2,
});
const model = { name: "Bearing housing.stl", mimeType: "model/stl", buffer };
const client = await chromium.launch({
  channel: "chrome",
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--enable-unsafe-swiftshader"],
});
const context = await client.newContext({
  baseURL: base, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5,
  reducedMotion: "reduce", locale: "en-US",
});
const page = await context.newPage();
page.setDefaultTimeout(25_000);
const button = (name, root = page) => root.getByRole("button", { name, exact: typeof name === "string" });
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const errors = [];
page.on("pageerror", error => errors.push(error.name));
await page.route("**/*", route => {
  const url = new URL(route.request().url());
  if (url.origin === base || ["data:", "blob:"].includes(url.protocol)) return route.continue();
  return route.abort();
});

async function shot(name, target = page) {
  const current = new URL(page.url());
  assert.equal(current.origin, base);
  assert(current.pathname.startsWith("/app/part/"));
  assert.equal(await page.locator('input[type="password"]:visible,input[type="email"]:visible').count(), 0);
  assert.doesNotMatch(await page.locator("body").innerText(), /@example\.|\btour-[a-f\d]+/i);
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const bytes = await target.screenshot({ path: new URL(name + ".png", out).pathname, animations: "disabled" });
  tour.frames.push({ name, sha256: hash(bytes) });
}

async function record() {
  const join = await context.request.post("/api/auth/signup", {
    headers: { origin: base }, maxRedirects: 0,
    data: { email: "tour-" + randomUUID() + "@example.com", password: "Hw9" + randomBytes(18).toString("hex"), name: "Design Team" },
  });
  assert.equal(join.ok(), true, "Local signup returned " + join.status());
  const machine = await context.request.post("/api/proxy/machine-inventory", {
    headers: { origin: base }, maxRedirects: 0,
    data: { name: "Workshop printer", process: "fdm", count: 1, materials: ["PLA", "PETG"],
      capabilities: { x: 256, y: 256, z: 256, nozzle_dia_mm: 0.4 } },
  });
  assert.equal(machine.ok(), true, "Workshop returned " + machine.status());
  const visit = await page.goto("/app/check");
  assert.equal(visit.status(), 200);
  assert.equal(visit.headers()["x-proofshape-build"], commit);
  const zone = page.getByRole("group", { name: "Drop a CAD file here" });
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), button("Choose a file", zone).click()]);
  await picker.setFiles(model);
  const after = path => page.waitForResponse(res => res.request().method() === "POST"
    && new URL(res.url()).pathname === "/api/proxy/validate" + path, { timeout: 180_000 });
  const [checked, priced] = await Promise.all([after(""), after("/cost"), button("Check it").click()]);
  assert.equal(checked.status(), 200);
  assert.equal(priced.status(), 200);
  const { filename, geometry } = await checked.json();
  assert.equal(filename, model.name);
  assert(geometry.is_watertight && geometry.volume_mm3 > 0);
  const { saved, estimates, quantities, decision, material_class, assumptions } = await priced.json();
  assert(saved?.id && estimates.length && quantities.length > 2);
  const read = await context.request.get("/api/proxy/cost-decisions/" + encodeURIComponent(saved.id));
  assert.equal(read.status(), 200);
  const record = await read.json();
  assert.equal(record.id, saved.id);
  assert.equal(record.is_public, false);
  assert.equal(material_class, "polymer");
  assert.equal(record.result.material_class, material_class);
  assert.equal(assumptions.find(item => item.name === "material_class")?.provenance, "DEFAULT");
  assert.equal(record.result.assumptions.find(item => item.name === "material_class")?.provenance, "DEFAULT");
  assert.deepEqual(record.result.estimates, estimates);
  assert.equal(record.mesh_hash, hash(buffer));
  assert.equal(record.filename, filename);
  tour.part = { sha256: hash(buffer), volume: geometry.volume_mm3 };
  tour.workshop = checkWorkshop(await machine.json(), geometry, estimates, record.result);
  // Compare the public price labels with the cost service and the saved record.
  // Keep only price facts about this generated housing in the evidence.
  const cents = value => {
    assert(Number.isFinite(value) && value > 0);
    return Math.round(value * 100);
  };
  tour.options = quantityViews.map(({ units }) => {
    const pair = decision.options[units];
    assert(pair?.in_house && pair.outside);
    assert.deepEqual(pair, record.result.decision.options[units]);
    const matches = rows => rows.filter(e => e.process === "fdm" && e.quantity === units &&
      e.material === pair.in_house.material && cents(e.unit_cost_usd) === cents(pair.in_house.unit_cost_usd));
    const rows = matches(estimates);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows, matches(record.result.estimates));
    const { material, line_items: lines, confidence, qty_model: model } = rows[0];
    assert.equal(material, "PLA");
    assert.equal(model.per_plate[0].parts, 3);
    assert.equal(confidence.validated, false);
    assert.equal(confidence.method, "assumption-band");
    assert.equal(pair.outside.material, material);
    const mold = decision.if_redesigned[units];
    assert.deepEqual(mold, record.result.decision.if_redesigned[units]);
    if (mold) assert.equal(mold.material, "PP (Molded)");
    // The same-process outside quote lives only in options. The other
    // prices must have their own finished route in the saved estimates.
    for (const pick of [pair.in_house, mold].filter(Boolean)) {
      const row = estimates.find(e => e.quantity === units && e.process === pick.process && e.material === pick.material);
      assert(row?.route_complete === true && finishedEstimate(row));
      assert.equal(row.unit_cost_usd, pick.unit_cost_usd);
    }
    return {
      units,
      printing: {
        machine: cents(lines.machine), setup: cents(lines.amortized_fixed), material: cents(lines.material),
      },
      material, redesignMaterial: mold?.material ?? null,
      laborCents: cents(lines.labor),
      lowCents: cents(confidence.low_usd),
      highCents: cents(confidence.high_usd),
      makeCents: cents(pair.in_house.unit_cost_usd),
      buyCents: cents(pair.outside.unit_cost_usd),
      process: pair.in_house.process,
      outside: pair.outside.process,
      buySameProcess: !!pair.outside.same_process,
      redesignCents: mold ? cents(mold.unit_cost_usd) : null,
      redesignProcess: mold?.process ?? null,
    };
  });
  for (const view of quantityViews) {
    const prices = tour.options.find(option => option.units === view.units);
    assert.equal(prices.makeCents, view.unitCents);
    assert.equal(prices.buyCents, view.buyCents);
    assert.deepEqual(prices.printing, printingCosts);
    assert.equal(prices.laborCents, view.laborCents);
    assert.equal(prices.lowCents, view.lowCents);
    assert.equal(prices.highCents, view.highCents);
    assert.equal(prices.process, "fdm");
    assert.equal(prices.outside, "fdm");
    assert.equal(prices.buySameProcess, true);
    assert.equal(prices.redesignCents, view.redesignCents ?? null);
    assert.equal(prices.redesignProcess, view.redesignCents ? "injection_molding" : null);
  }
  if (process.argv.includes("--prices-only")) {
    assert.deepEqual(errors, []);
    tour.passed = true;
    return;
  }
  const panel = page.getByRole("status", { name: "Checked", exact: true });
  await button("Open result", panel).click();
  await panel.waitFor({ state: "hidden" });
  const modes = page.getByRole("navigation", { name: "Questions about this part" });
  const sheet = page.getByRole("complementary", { name: "The answer" });
  await sheet.getByRole("heading", { name: "Ways to make it" }).waitFor();
  const body = page.locator("button.obj.l-make");
  await page.locator("button.obj canvas").waitFor();
  await page.locator('.ptools button[aria-pressed][aria-disabled="false"]').first().waitFor();
  await page.waitForLoadState("networkidle");
  await shot("process");
  console.log("Capturing the model in the workspace");
  for (let turn = 0; turn < 36; turn++) {
    await body.press("ArrowRight");
    // Move focus off the viewer before recording the clean canvas.
    await page.mouse.click(738, 283);
    await shot("view-" + String(turn).padStart(2, "0"), body.locator("canvas"));
  }
  assert(new Set(tour.frames.slice(-36).map(f => f.sha256)).size >= 5);
  await button("X-ray").click();
  assert.equal(await button("X-ray").getAttribute("aria-pressed"), "true");
  await shot("xray");
  await shot("inside", body.locator("canvas"));
  await button("X-ray").click();
  const open = async (name, match) => {
    const target = button(match, modes);
    await target.click();
    assert.equal(await target.getAttribute("aria-pressed"), "true");
    await page.mouse.move(6, 6);
    await page.waitForLoadState("networkidle");
    await shot(name);
  };
  await open("cost", /^Cost/);
  const orders = page.getByRole("group", { name: "Quantity", exact: true });
  for (const amount of quantities) {
    const text = amount.toLocaleString("en-US");
    await button(text, orders).click();
    await sheet.getByText("At " + text + ", cheapest first", { exact: true }).waitFor();
    const prices = sheet.locator(".rank .mr .c.num");
    await prices.first().waitFor();
    const cheapest = (await prices.first().innerText()).trim();
    const candidates = estimates.filter(e => e.quantity === amount && finishedEstimate(e)).map(e =>
      e.unit_cost_usd?.toLocaleString("en-US", { style: "currency", currency: "USD" }));
    assert(candidates.includes(cheapest));
    const selected = (await page.locator(".cost-caption b").first().innerText()).trim();
    const conditional = /if redesigned/i.test(await sheet.locator(".rank .mr").first().innerText());
    tour.results.push({ amount, lowestDisplayed: cheapest, conditional, selected });
    await page.mouse.move(6, 6);
    await shot("cost-" + amount);
  }
  await button("100", orders).click();
  await open("shop", /^In-house/);
  // Decision shows the account address. Demonstrate make or buy in the
  // process comparison, which does not display account details.
  await open("specs", /^Specs/);
  await open("make", /^Process/);
  await button("All problems", sheet).click();
  const entries = sheet.getByRole("button", { name: /Open it on the part/ });
  await entries.first().waitFor();
  await shot("problems");
  const count = await entries.count();
  console.log("Reviewing " + count + " design findings");
  for (let index = 0; index < Math.min(count, 6); index++) {
    await entries.nth(index).click();
    await page.mouse.move(6, 6);
    await sheet.getByRole("heading").first().waitFor();
    await page.waitForLoadState("networkidle");
    await shot("finding-" + index);
    const turn = button("Turn to it", sheet);
    if (await turn.isEnabled({ timeout: 900 }).catch(() => false)) {
      await turn.click();
      await shot("location-" + index);
    }
    await button(/^All \d+ problems$/, sheet).click();
    await entries.first().waitFor();
  }
  assert.deepEqual(errors, []);
  tour.passed = true;
}

try {
  await record();
} catch (error) {
  console.error("Product capture stopped after " + (tour.frames.at(-1)?.name || "setup"));
  console.error(error.name);
  console.error(error.stack?.split("\n").filter(line => line.includes("record-product.mjs:")).join("\n"));
  process.exitCode = 1;
} finally {
  await writeFile(new URL("capture.json", out), JSON.stringify(tour, null, 2) + "\n");
  await client.close();
}
