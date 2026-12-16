// Run from test_packaged_transport_reopens_real_http_receipt via FUSION_PALETTE_PROOF_DIR.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { createInterface } from "node:readline";

const { chromium } = createRequire(new URL("../../../frontend/package.json", import.meta.url))(
  "playwright-core",
);
const dir = process.argv[2];
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
assert.equal(fs.readdirSync(dir).length, 0, "Use an empty private directory");
const incoming = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const receive = async () => JSON.parse((await incoming.next()).value);
const ask = async (msg) => {
  process.stdout.write(JSON.stringify(msg) + "\n");
  return receive();
};
const { url, archive_sha256 } = await receive();
assert.equal(new URL(url).protocol, "file:");
const fixture = fs.readFileSync(new URL("../../../backend/tests/assets/cube.step", import.meta.url));
const digest = createHash("sha256").update(fixture).digest("hex");
const browser = await chromium.launch({ headless: true });
const checks = [],
  frames = [],
  errors = [];
let success = false;
try {
  for (const [index, width] of [320, 960].entries()) {
    const page = await browser.newPage({ viewport: { width, height: 720 } });
    page.setDefaultTimeout(10000);
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route(/^https?:/, (r) => {
      errors.push("Unexpected network request from palette");
      return r.abort();
    });
    const passed = (label) => checks.push(width + " · " + label);
    const frame = async (name) => {
      const key = width + "-" + name;
      await page.screenshot({ path: path.join(dir, key + ".png"), fullPage: true });
      frames.push(key);
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        key + " overflow",
      );
      passed(name + " fits horizontally");
    };
    let last;
    await page.exposeFunction("invoke", async (action, fields) => {
      last = await ask({ action, fields });
      return last.message;
    });
    await page.addInitScript(() => {
      window.completed = 0;
      window.adsk = {
        fusionSendData: async (action, fields) => {
          const reply = await window.invoke(action, JSON.parse(fields));
          if (reply) window.fusionJavaScriptHandler.handle("scalecad", JSON.stringify(reply));
          window.completed++;
        },
      };
    });
    await page.goto(url);
    const click = (label) => page.getByRole("button", { name: label, exact: true }).click();
    const step = async (label, expected) => {
      const done = await page.evaluate(() => window.completed);
      await click(label);
      await page.waitForFunction((n) => window.completed === n + 1, done, { timeout: 60000 });
      assert.equal(last.message?.view, expected, label);
      passed(label + " → " + expected);
    };
    const text = async (s) => page.getByText(s, { exact: true }).waitFor();
    await ask({ active: "long" });
    await step("Preview export", "preview");
    await text("عينة · 部品 · Série ".padEnd(112, "X"));
    await frame("long-label");
    await step("Cancel", "start");
    await ask({ active: "original" });
    await step("Preview export", "preview");
    await text("試作 bracket");
    await text("urn:fixture:1?v=2");
    await text(digest);
    await text("mm");
    assert.equal(last.exported, index * 2 + 2);
    await frame("source");
    const qty = page.getByRole("textbox");
    const send = "Send STEP and check";
    await click(send);
    await text("Select a material and enter 1 to 10 whole lot sizes between 1 and 1,000,000.");
    await page.getByRole("combobox").selectOption("aluminum");
    for (const invalid of ["1000001", "50, 50", "1,2,3,4,5,6,7,8,9,10,11"]) {
      await qty.fill(invalid);
      await click(send);
      assert.match(await page.locator(".error").innerText(), invalid === "50, 50" ? /distinct/ : /1 to 10/);
    }
    assert.equal(await page.evaluate(() => window.completed), 3);
    passed("Empty, duplicate, too many and oversized lots stay local");
    await qty.fill("50, 500");
    await step(send, "unconfirmed");
    await text("Receipt unconfirmed");
    await text("50, 500");
    await text(digest);
    assert.equal(last.exported, index * 2 + 2);
    await frame("lost-receipt");
    await step("Retry same export", "result");
    assert.equal(last.exported, index * 2 + 2);
    await text("試作 bracket · Revision 2");
    await page.locator("summary").click();
    await text("50, 500");
    await text(digest);
    await text("aluminum");
    await frame("result");
    assert.doesNotMatch(await page.locator("main").innerText(), /No blocking findings|best route/i);
    assert.match(await page.locator("main").innerText(), /Blocking findings for 6 of 21 processes/);
    const cells = await page.locator("td").allTextContents();
    assert(!cells.includes("die casting"));
    assert.deepEqual(cells.slice(0, 4), ["cnc 3axis", "500", "18.64", "15.38 – 21.90"]);
    assert.equal(cells.length, 8 * 4);
    assert.match(await page.locator("main").innerText(), /Excluded 8 of 16 estimates/);
    passed("Failed casting routes stay out of the estimate table while checked routes remain");
    await ask({ active: "switched" });
    await step("Open saved record", "resume");
    await text("Saved record on hold");
    await text("urn:fixture:1");
    await text(digest);
    await text("Checking again does not upload a STEP file.");
    assert.equal(last.opened, index);
    await frame("hold");
    const resume = "Check active design and open";
    await ask({ active: "newer" });
    await step(resume, "resume");
    assert.equal(last.opened, index);
    await ask({ active: "original" });
    await step(resume, "opened");
    await text("Sent to your browser");
    await frame("sent");
    assert.equal(last.opened, index + 1);
    assert.equal(last.exported, index * 2 + 2);
    passed("Only the matching saved revision opens and no further STEP is exported");
    await step("Close result", "start");
    await page.close();
  }
  assert.deepEqual(errors, []);
  success = true;
} finally {
  fs.writeFileSync(
    path.join(dir, "results.json"),
    JSON.stringify({ success, archive_sha256, digest, checks, frames, errors }, null, 2),
  );
  await browser.close();
  process.stdin.destroy();
}
