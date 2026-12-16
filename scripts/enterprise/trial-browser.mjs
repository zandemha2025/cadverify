// Test the exported file offline. There is no application or buyer session here.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const { chromium } = createRequire(new URL("../../frontend/package.json", import.meta.url))("playwright-core");
assert.equal(process.argv.length, 3);
const folder = resolve(process.argv[2]);
const file = join(folder, "Try-a-decision.html");
const url = pathToFileURL(file).href;
const frames = join(folder, "frames");
mkdirSync(frames);
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 800 } });
page.setDefaultTimeout(5000);
const errors = [];
const checks = [];
const pricesMissing = /supplier price is unknown|target price are missing/;
page.on("pageerror", () => errors.push("script"));
page.on("console", msg => { if (msg.type() === "error") errors.push("console"); });
page.on("request", req => { if (req.url().split("#")[0] !== url) errors.push("outside file"); });
const button = name => page.getByRole("button", { name, exact: true });
const shot = name => page.screenshot({ fullPage: true, path: join(frames, name + ".png") });

async function layout() {
  const issues = await page.evaluate(() => {
    const all = Array.from(document.querySelectorAll("button,summary,aside,#outcome,.balance > div,.tool"));
    return all.filter(el => {
      const box = el.getBoundingClientRect();
      return box.width < 1 || box.left < -1 || box.right > innerWidth + 1 || el.scrollWidth > el.clientWidth + 1
        || (el.matches("button") && box.height < 44);
    }).map(el => el.tagName);
  });
  assert.deepEqual(issues, []);
  assert.equal(await page.locator("aside strong").innerText(), "Release on hold");
  assert.equal(await page.locator("a,form,input,iframe").count(), 0);
  assert.deepEqual(errors, []);
}

async function result(value, expected, detail, frame) {
  await page.getByText(expected, { exact: true }).waitFor();
  assert.equal(await page.locator("#outcome").innerText(), expected);
  assert.equal(await button(value).getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator(".choices [aria-pressed=true]").count(), 1);
  assert.deepEqual(await page.locator(".balance strong, .tool small").allTextContents(), detail);
  assert.match(await page.locator("#hold").textContent(), pricesMissing);
  await layout();
  checks.push(frame);
  if (!frame.startsWith("reset")) await shot(frame);
}

try {
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(url);
    const late = ["Day 12", "1 part short on day 10", ["4", "4", "−1", "0"]];
    const early = ["Day 9", "All 5 parts covered on day 10", ["4", "5", "0", "0"]];
    await result(...late, "spares-before-" + width);
    await button("Day 12").focus();
    await page.keyboard.press("Tab");
    assert(await button("Day 9").evaluate(el => el === document.activeElement));
    await page.keyboard.press("Enter");
    await result(...early, "spares-after-" + width);
    await page.reload();
    await result(...early, "reopen-" + width);
    await button("Reset exercise").click();
    await result(...late, "reset-stock-" + width);
    await button("Footwear tooling").click();
    const short = ["390 min", "Neither option fits", ["42 more minutes needed", "162 more minutes needed"]];
    await result(...short, "tool-before-" + width);
    await button("450 min").click();
    await result("450 min", "Only replacement fits", ["18 minutes left", "102 more minutes needed"], "tool-after-" + width);
    assert.deepEqual(await page.locator(".bar-title").allTextContents(), ["Replace432 min needed", "Refurbish552 min needed"]);
    await button("580 min").press("Space");
    await result("580 min", "Both options fit", ["148 minutes left", "28 minutes left"], "both-" + width);
    await button("Reset exercise").click();
    await result(...short, "reset-tools-" + width);
    if (!await page.locator("details").evaluate(el => el.open)) await page.locator("summary").click();
    await page.locator("code").waitFor();
    assert((await page.locator("code").textContent()).includes(process.env.GITHUB_SHA));
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    await layout();
    await shot("large-type-" + width);
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    for (const bad of ["#tools-0", "#stock-999999999999999999999", "#工房-ورشة-" + "x".repeat(512)]) {
      await page.goto(url + bad);
      await result(...late, "reset-unknown-" + width + "-" + bad.length);
    }
  }
  assert.deepEqual(errors, []);
  writeFileSync(join(folder, "checks.json"), JSON.stringify({
    revision: process.env.GITHUB_SHA,
    sha256: createHash("sha256").update(readFileSync(file)).digest("hex"), checks,
  }, null, 2) + "\n");
} catch (error) {
  await shot("failure").catch(() => {});
  throw error;
} finally {
  await browser.close();
}
