import { chromium } from "../../frontend/node_modules/playwright-core/index.mjs";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
const [origin, out, demo, worst, legacy] = process.argv.slice(2);
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const browser = await chromium.launch();
const problems = [];
const checks = [];
try {
  const context = await browser.newContext({recordVideo: {dir: out}, serviceWorkers: "block"});
  await context.route("**/*", r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror", e => problems.push(e.message));
  async function check(name, selector) {
    const overflow = await page.locator(selector).evaluate(el => Math.max(
      document.documentElement.scrollWidth - innerWidth, el.scrollWidth - el.clientWidth));
    await page.evaluate(async () => { await document.fonts.ready; await Promise.all(document.getAnimations().filter(a => Number.isFinite(a.effect.getTiming().iterations)).map(a => a.finished.catch(() => {}))); });
    await page.screenshot({path: out + "/" + name + ".png"});
    checks.push({name, overflow});
    if (overflow > 1) problems.push(name + " horizontal overflow " + overflow);
  }
  try {
    for (const [i, link] of [demo, worst].entries()) {
      const width = i ? 390 : 1280;
      const qty = i ? 1000000 : 420;
      await page.setViewportSize({width, height: 850});
      await page.goto(origin + link);
      assert.ok(!(await page.locator("body").innerText()).includes("1,200 a year"));
      const send = page.getByRole("button", {name:"Send quote"});
      await page.getByLabel("Price each").fill("12.75");
      assert.ok(await send.isDisabled());
      await page.getByLabel("Manufacturing process").selectOption("cnc_5axis");
      await page.getByLabel("Shop (optional)").fill("StudyShop" + (i ? " · 長崎 " + "PrecisionTooling".repeat(6) : ""));
      await page.getByLabel("Lead time").fill(i ? "3650" : "7");
      await send.scrollIntoViewIfNeeded();
      await check("quote-" + width, "section[aria-label='Send your quote']");
      const req = page.waitForRequest(r => r.url().endsWith("/quote") && r.method() === "POST");
      await send.click();
      const body = (await req).postDataJSON();
      assert.equal(body.process, "cnc_5axis");
      assert.equal(body.quantity, qty);
      const sent = page.locator("section[aria-label='Quote sent']");
      await sent.waitFor();
      await sent.scrollIntoViewIfNeeded();
      assert.ok((await sent.innerText()).includes(qty.toLocaleString("en-US")));
      await check("receipt-" + width, "section[aria-label='Quote sent']");
    }
    await page.goto(origin + legacy);
    await page.getByText(/Ask the buyer for a new link/).first().waitFor();
    assert.equal(await page.getByRole("button", {name:"Send quote"}).count(), 0);
    for (const width of [1280, 390, 320, 640]) {
      await page.setViewportSize({width, height: 850});
      for (const data of ["demo", "worst"]) {
        await page.goto(origin + "/proof-fixture?data=" + data);
        const qty = data === "demo" ? 420 : 10000000;
        await page.waitForFunction(q => document.querySelector("input[inputmode=numeric]")?.value === String(q), qty);
        if (width === 640) await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
        const cad = page.getByRole("checkbox",{name:/Include the CAD file/});
        const label = "consent-" + data + "-" + width;
        await check(label, "[role=dialog]");
        if (await cad.isChecked()) problems.push(label + " preselects CAD");
        if (data === "worst") {
          const quantity = page.getByLabel("Quantity", {exact:true});
          await quantity.fill("رقم");
          await page.getByRole("button", {name:"Create and copy"}).click();
          const warning = page.getByRole("dialog").getByRole("alert");
          await warning.filter({hasText:"Quantity is a whole number"}).waitFor();
          assert.equal(await page.locator("output").textContent(), "");
          assert.doesNotMatch(await page.getByRole("dialog").innerText(), /Quantity: (NaN|Infinity)/);
          await quantity.fill(String(qty));
          await warning.waitFor({state:"detached"});
        }
        const optedIn = width === 390;
        if (optedIn) await cad.check();
        await page.getByRole("button", {name:"Create and copy"}).click();
        await page.waitForFunction(() => document.querySelector("output")?.textContent?.includes("include_cad"));
        const payload = JSON.parse(await page.locator("output").textContent());
        if (payload.include_cad !== optedIn || payload.include_cost !== false || payload.quantity !== qty)
          problems.push(label + " incorrect outbound fields");
      }
    }
  } catch (e) {
    await page.screenshot({path: out + "/failure.png"});
    throw e;
  } finally {
    await context.close();
    // Publish only named fixture checks and counts. Browser errors can contain temporary links.
    await writeFile(out + "/checks.json", JSON.stringify({checks, problemCount: problems.length}, null, 2));
  }
  assert.deepEqual(problems, []);
} finally {
  await browser.close();
}
