// Exercise the shipped palette HTML with a local stand-in for Fusion's event bridge.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const { chromium } = createRequire(new URL("../../frontend/package.json", import.meta.url))("playwright-core");
const dir = process.env.E2E_ARTIFACT_DIR;
assert(dir, "Set E2E_ARTIFACT_DIR to a new private directory.");
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
assert.equal(fs.readdirSync(dir).length, 0, "Choose an empty proof directory");

const browser = await chromium.launch({ headless: true });
const checks = [];
const frames = [];
const errors = [];
try {
  for (const width of [320, 960]) {
    const passed = (label) => checks.push([width + "px · " + label, true]);
    const page = await browser.newPage({ viewport: { width, height: 720 } });
    page.setDefaultTimeout(3500);
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route(/^https?:/, (r) => {
      errors.push("Unexpected network request");
      return r.abort();
    });
    const frame = async (name) => {
      const key = width + "-" + name;
      await page.screenshot({ path: path.join(dir, key + ".png"), fullPage: true });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), key + " overflow");
      frames.push(key);
      passed(name + " fits the viewport");
    };
    const click = (name) => page.getByRole("button", { name, exact: true }).click();
    const last = () => page.evaluate(() => window.commands.at(-1));
    await page.goto(new URL("../../integrations/fusion360/palette.html", import.meta.url).href);
    await click("Preview export");
    await page.getByText(/Fusion bridge is unavailable/).waitFor();
    await page.evaluate(() => {
      window.commands = [];
      window.adsk = {
        fusionSendData(action, body) {
          window.commands.push({ action, body: JSON.parse(body) });
          if (window.offline) return Promise.reject(new Error("SENSITIVE"));
        },
      };
    });

    const source = {
      label: width === 320 ? "Série-A · 部品 رقم ٤٠ <b>cover</b> " + "X".repeat(65) : "Fixture plate",
      document_id: "urn:test:sample." + "b".repeat(width === 320 ? 330 : 12),
      revision: 8,
      version_id: "sample/version/8",
      host_version: "test.1",
      exported_units: "mm",
      artifact_sha256: "de".repeat(32),
    };
    const sample = {
      source,
      size: 15120,
      api: "http://127.0.0.1:8080",
      site: "Demo site",
      web: "http://127.0.0.1:3000",
    };
    const values = { material: "steel", quantities: [1, 1000000] };
    const show = (event) =>
      page.evaluate((e) => window.fusionJavaScriptHandler.handle("scalecad", JSON.stringify(e)), event);
    const submit = async () => {
      await click("Preview export");
      assert.deepEqual(await last(), { action: "preview", body: {} });
      await show({ view: "preview", ...sample });
      await click("Send STEP and check");
      await page.getByText(/Select a material and enter/).waitFor();
      await page.locator("select").selectOption("steel");
      await page.locator("input").fill("50,50");
      await click("Send STEP and check");
      await page.getByText(/Use distinct/).waitFor();
      assert.deepEqual(await last(), { action: "preview", body: {} });
      await page.locator("input").fill("1,1000000");
      await click("Send STEP and check");
      assert.deepEqual(await last(), { action: "confirm", body: values });
      await show({ view: "unconfirmed", ...sample, ...values, retry_after_s: 5 });
    };
    await submit();
    passed("Material and quantity checks precede explicit confirmation");
    await frame("unconfirmed");
    await page.getByText("Receipt unconfirmed").waitFor();
    const text = await page.locator("main").innerText();
    for (const value of [source.label, source.artifact_sha256, sample.api, "steel", "1000000", "5 seconds"]) {
      assert(text.includes(value), "Missing retry detail " + value);
    }
    assert.equal(await page.locator("main b, input, select").count(), 0);
    passed("The receipt displays immutable settings and file identity");
    await click("Retry same export");
    assert.deepEqual(await last(), { action: "retry", body: {} });
    await show({
      view: "result",
      label: source.label,
      revision: 8,
      model: {
        verdict: "Review the manufacturing checks",
        issues: [],
        costs: [],
        deep_link: "/app/parts/records/X",
      },
    });
    await frame("result");
    await click("Open saved record");
    assert.deepEqual(await last(), { action: "open", body: {} });
    passed("Retry and reopen pass no replacement data or destination");
    await click("Close result");
    await show({ view: "start" });
    await submit();
    await click("Discard local copy");
    assert.deepEqual(await last(), { action: "cancel", body: {} });
    await show({ view: "start" });
    await page.evaluate(() => {
      window.offline = true;
    });
    await click("Preview export");
    await page.getByText(/Fusion bridge disconnected/).waitFor();
    assert(!(await page.locator("main").innerText()).includes("SENSITIVE"));
    passed("Cancel discards the copy and a rejected bridge hides its error details");
    await frame("disconnected");
    await page.close();
  }
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify({ checks, frames, errors }, null, 2));
  console.log("Verified local palette, synthetic bridge,", frames.length, "frames");
} finally {
  await browser.close();
}
