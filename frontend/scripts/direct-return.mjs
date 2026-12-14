import assert from "node:assert/strict";
import { disposable, expectStatus } from "./workspace-privacy.mjs";

export async function checkDirectReturn({ page, base, proof, frame, fits, select, unobstructed, savedPrice, file }) {
  if (base !== "http://localhost:3000" || !disposable(process.env)) throw new Error("Requires isolated conversion job");
  proof.current = "Open the exact saved price from Home after leaving a direct part check";
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + "/app/check");
  const drop = page.getByRole("group", { name: "Drop a CAD file here" });
  await select(file, drop.getByRole("button", { name: "Choose a file", exact: true }));

  // Delay the original validation request until Home shows the running check.
  const bar = page.getByRole("region", { name: "Work in progress" });
  const validate = base + "/api/proxy/validate";
  const start = request => request.url() === validate && request.method() === "POST";
  const home = Promise.withResolvers();
  const hold = async route => { await home.promise; await route.continue(); };
  await page.route(validate, hold);
  async function leave() {
    try {
      await Promise.all([
        page.waitForRequest(start, { timeout: 45_000 }),
        drop.getByRole("button", { name: "Check it", exact: true }).tap(),
      ]);
      await page.getByRole("button", { name: "Hide progress", exact: true }).tap();
      await page.getByRole("navigation", { name: "Main", exact: true }).getByRole("link", { name: "Home", exact: true }).tap();
      await page.waitForURL(base + "/app");
      await bar.getByText("Checking " + file.name, { exact: true }).waitFor();
    } finally {
      home.resolve();
    }
  }
  const [measured, priced] = await Promise.all([
    expectStatus(page.waitForResponse(r => start(r.request()), { timeout: 120_000 })),
    page.waitForResponse(r => r.url() === validate + "/cost" && r.request().method() === "POST", { timeout: 120_000 }),
    leave(),
  ]).finally(() => page.unroute(validate, hold));
  const measuredPart = await measured.json();
  assert.equal(measuredPart.filename, file.name);
  assert.equal(measuredPart.geometry.is_watertight, true);
  const { id, hash, material } = await savedPrice(file, priced);

  const item = bar.getByRole("status").filter({ hasText: "Checked " + file.name });
  const open = item.getByRole("link", { name: "Open", exact: true });
  await open.waitFor();
  await fits();
  await frame("direct-bar-390");
  assert(await unobstructed(open));
  const destination = "/app/part/" + hash + "?record=" + id;
  assert.equal(await open.getAttribute("href"), destination);
  const [response] = await Promise.all([
    expectStatus(page.waitForResponse(base + "/api/proxy/cost-decisions/" + id)),
    open.tap(),
  ]);
  const record = await response.json();
  assert.equal(record.id, id);
  assert.equal(record.mesh_hash, hash);
  assert.equal(record.filename, file.name);
  assert.equal(record.is_public, false);
  assert.equal(record.result.material_class, material);

  const sheet = page.getByRole("complementary", { name: "The answer" });
  const methods = sheet.getByRole("heading", { name: "Ways to make it", exact: true });
  await page.getByRole("heading", { name: file.name, exact: true }).waitFor();
  await methods.waitFor();
  await sheet.and(page.locator(":focus")).waitFor();
  await fits();
  await frame("direct-opened-390");
  assert(await unobstructed(methods));
  assert(await sheet.evaluate(el => el === document.activeElement));
  const shown = new URL(page.url());
  assert.equal(shown.origin + shown.pathname, base + "/app/part/" + hash);
  assert.deepEqual(shown.searchParams.getAll("record"), [id]);
  proof.checks.push({ name: proof.current, direct: true, background: true, matchingHash: true,
    matchingRecord: true, isPublic: record.is_public, focusedAnswer: true });
}
