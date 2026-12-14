// Exercise the real site, session, checker and saved record on the disposable CI app.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { BoxGeometry, Mesh } from "three";
import { STLExporter } from "three/addons/exporters/STLExporter.js";
import { checkPublicPage } from "../../scripts/e2e/public-site-journey.mjs";
import { checkFinishedPrice } from "./first-cost.mjs";

const base = "http://localhost:3000";
const out = new URL("../../.gstack/qa-reports/website-redesign/conversion/", import.meta.url);
const signup = "/api/auth/signup";
const validate = "/api/proxy/validate";
const cost = validate + "/cost";
const commit = process.env.GITHUB_SHA;
assert.equal(new URL(process.env.DATABASE_URL).hostname, "localhost", "Requires a disposable database");
assert.equal(process.env.GITHUB_ACTIONS, "true");
assert.match(commit, /^[0-9a-f]{40}$/);
assert.equal(process.env.NEXT_PUBLIC_UI_V4, "1");
await mkdir(out, { recursive: true });

const browser = await chromium.launch({
  channel: "chrome",
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--enable-unsafe-swiftshader"],
});
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
const page = await context.newPage();
const journey = { commit, checks: [], passed: false };
const posts = [];
const errors = [];
const pathOf = request => new URL(request.url()).pathname;
page.setDefaultTimeout(20_000);
page.on("pageerror", error => { errors.push(error.name); });
page.on("request", request => {
  if (request.method() === "POST") posts.push(pathOf(request));
  if (/(posthog\.com|rb2b\.com|reb2b\.com)$/.test(new URL(request.url()).hostname)) errors.push("Unconsented analytics");
});
page.on("response", response => {
  if (response.status() >= 500) errors.push("HTTP " + response.status());
});

function step(name) {
  journey.current = name;
  console.log("Checking " + name);
}

function verified(evidence = {}) {
  journey.checks.push({ name: journey.current, ...evidence });
}

async function frame(name) {
  await page.evaluate(() => document.fonts.ready);
  // Only capture an empty form or synthetic geometry. Never persist typed credentials.
  assert.equal(await page.locator('input[type="password"],input[type="email"]').evaluateAll(
    inputs => inputs.some(input => input.value.length > 0)), false);
  await page.screenshot({ path: new URL(name + ".png", out).pathname, animations: "disabled" });
}

async function fits() {
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "Page overflows");
}

const button = page.getByRole("button", { name: "Check my part", exact: true });
const banner = page.getByRole("banner");
async function home() {
  const response = await page.goto(base + "/", { waitUntil: "networkidle" });
  assert.equal(response.status(), 200);
  assert.equal(response.headers()["x-proofshape-build"], commit);
  await checkPublicPage(page, "/");
  assert.match(await page.locator("#file-use").innerText(), /Only choose files you’re allowed to upload/);
  await fits();
  const bounds = await button.evaluate(element => {
    const { x, y, width, height, bottom } = element.getBoundingClientRect();
    return { visible: y >= 0 && bottom <= innerHeight && element.contains(document.elementFromPoint(x + width / 2, y + height / 2)),
      buttonBottom: Math.ceil(bottom), viewportHeight: innerHeight };
  });
  assert(bounds.visible, "The file picker is covered or below the first screen");
  return bounds;
}

async function privacy() {
  step("Privacy choices open only on request and can be declined");
  const choices = page.getByRole("button", { name: "Privacy choices", exact: true });
  const dialog = page.getByRole("dialog", { name: "Privacy choices" });
  assert.equal(await page.getByRole("dialog").count(), 0);
  await choices.click();
  await dialog.waitFor();
  await fits();
  assert.equal(await dialog.locator("input:checked").count(), 0);
  await frame("privacy");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await choices.click();
  await dialog.getByRole("button", { name: "Decline all" }).click();
  await dialog.waitFor({ state: "hidden" });
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("scalecad_privacy_choices_v3")));
  assert.deepEqual([saved?.analytics, saved?.recordings, saved?.visitors], [false, false, false]);
  verified();
}

const makePart = (name, length) => {
  const mesh = new Mesh(new BoxGeometry(length, 20, 12));
  const bytes = new STLExporter().parse(mesh, { binary: true });
  return { name, mimeType: "model/stl", buffer: Buffer.from(bytes.buffer) };
};

async function select(file) {
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), button.tap()]);
  await picker.setFiles(file);
}

async function enter() {
  await page.locator("#name").fill("Part Reviewer");
  await page.locator("#email").fill("part-" + randomUUID() + "@example.com");
  await page.locator("#password").fill("Q7!" + randomBytes(16).toString("hex"));
}

// Observe committed browser state without reading the file, account, or attempt keys.
async function pendingCounts() {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open("scalecad-pending-part");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      try {
        const keys = db.transaction("parts", "readonly").objectStore("parts").getAllKeys();
        keys.onerror = () => reject(keys.error);
        keys.onsuccess = () => resolve({ accepted: keys.result.includes("pending"), total: keys.result.length });
      } catch (error) { reject(error); } finally { db.close(); }
    };
  }));
}

async function unobstructed(locator) {
  return locator.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight
      && [0.1, 0.5, 0.9].every(y => el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height * y)));
  });
}

async function openCosts(result, mobile) {
  const panel = page.getByRole("status", { name: "Checked", exact: true });
  const ready = panel.getByRole("button", { name: "Open result", exact: true });
  const materials = panel.getByRole("radiogroup", { name: "Material class" });
  await materials.waitFor();
  for (const choice of await materials.getByRole("radio").all()) {
    assert(await unobstructed(choice), "A material choice is covered at the original result size");
  }
  if (mobile) {
    await page.setViewportSize({width: 320, height: 568});
    await panel.getByRole("button", { name: "Close", exact: true }).focus();
    await page.keyboard.press("Tab");
    const plastic = materials.getByRole("radio", { name: "Plastic", exact: true });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert(await plastic.evaluate(button => button === document.activeElement), "Material stays in keyboard order");
    assert(await unobstructed(plastic), "File actions must not cover the focused choice");
    await frame("material-320");
  }
  assert(await unobstructed(ready), "Result action must stay visible");
  await ready.tap();
  await panel.waitFor({state: "hidden"});
  await page.waitForLoadState("networkidle");
  const modes = page.getByRole("navigation", { name: "Questions about this part" });
  const costTab = modes.getByRole("button", { name: /^Cost/ });
  const sheet = page.getByRole("complementary", { name: "The answer" });
  // The inactive Specs form remains mounted to preserve edits. Target the actual process answer.
  const answerTitle = sheet.getByRole("heading", { name: "Ways to make it", exact: true });
  await answerTitle.waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "The answer");
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await frame(mobile ? "opened-320" : "opened-1440");
  assert.equal(await page.getByRole("button", { name: "Skip tips" }).count(), 0, "Open result must show the answer directly");
  assert(await unobstructed(costTab), "The Cost tab is covered after opening the result");
  if (mobile) {
    assert(await unobstructed(answerTitle), "Open result must show the answer without scrolling past the model");
    assert(await sheet.evaluate(el => el === document.activeElement), "Focus the result the visitor opened");
    const preview = page.getByRole("region", { name: "The part", exact: true });
    const model = preview.getByRole("button", { name: /^The part\. Drag/ });
    await model.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await frame("model-320");
    const [meta, body, tools] = await Promise.all([preview.locator(".hud"), model, preview.locator(".ptools")].map(el => el.boundingBox()));
    assert(meta.y + meta.height <= body.y && body.y + body.height <= tools.y, "File details or controls overlap the model");
    assert(await unobstructed(model), "Model interaction must stay visible");
    await modes.getByRole("button", { name: /^Process/ }).tap();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "The answer");
    assert(await unobstructed(answerTitle), "Process returns to the visible result");
    const header = page.locator("header.bar");
    const top = await header.locator(".brand, .check-action button, .bell, .av").evaluateAll(items =>
      items.map(item => { const r = item.getBoundingClientRect(); return r.top + r.height / 2; }));
    assert.equal(top.length, 4);
    assert(Math.max(...top) - Math.min(...top) < 2, "Account control wrapped onto its own line");
  }
  await costTab.tap();
  const group = sheet.getByText(/^At [\d,]+, cheapest first$/);
  await group.waitFor();
  async function verifyPrices() {
    const quantity = Number((await group.innerText()).match(/[\d,]+/)[0].replaceAll(",", ""));
    const values = result.estimates.filter(row => row.quantity === quantity)
      .map(row => row.unit_cost_usd).filter(Number.isFinite).map(value => value.toLocaleString("en-US",
        { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 }));
    const ranking = sheet.locator(".rank .mr .c.num");
    await ranking.first().waitFor();
    const displayed = (await ranking.allInnerTexts()).map(v => v.trim());
    assert(displayed.length > 0, "Expected unit costs");
    let prior = -1;
    for (const value of displayed) {
      const index = values.indexOf(value);
      assert.notEqual(index, -1, "Displayed unit cost differs from the estimate at the shown quantity");
      values.splice(index, 1);
      const amount = Number(value.replace(/[$,]/g, ""));
      assert(amount >= prior, "The lowest cost must appear first");
      prior = amount;
    }
    return { quantity, displayedCostsMatched: displayed.length };
  }
  const initial = await verifyPrices();
  const orders = page.getByRole("group", { name: "Quantity", exact: true });
  const sizes = orders.getByRole("button");
  const counts = await sizes.count();
  assert(counts > 1, "Expected multiple measured quantities");
  if (mobile) {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await frame("arrival-cost-320");
    assert(await unobstructed(orders), "Cost must lead to order sizes without another scroll");
  }
  await fits();
  await frame(mobile ? "cost-320" : "cost-1440");
  if (mobile) {
    const rows = sheet.locator(".rank button");
    const fullNames = await rows.evaluateAll(els => els.every((row, i) =>
      row.querySelector("b").scrollWidth <= row.querySelector("b").clientWidth + 1
      && row.querySelector("small").scrollWidth <= row.querySelector("small").clientWidth + 1
      && (i === 0 || row.getBoundingClientRect().top >= els[i-1].getBoundingClientRect().bottom - 1)));
    assert(fullNames, "Process names and route details must fit without overlap");
    for (const choice of await sizes.all()) {
      assert(await unobstructed(choice), "Covered phone quantity");
    }
    await sizes.last().tap();
    const updated = await verifyPrices();
    assert.equal(updated.quantity, Number((await sizes.last().innerText()).replaceAll(",", "")));
    assert.notEqual(updated.quantity, initial.quantity);
    await frame("cost-quantity-320");
    await orders.getByRole("button", { name: initial.quantity.toLocaleString("en-US"), exact:true }).tap();
    assert.deepEqual(await verifyPrices(), initial);
    await rows.first().evaluate(row => row.scrollIntoView({block:"center", behavior:"instant"}));
    await frame("cost-rows-320");
    await rows.first().focus();
    for (let i = 1; i < initial.displayedCostsMatched; i++) {
      await page.keyboard.press("Tab");
      assert(await rows.nth(i).evaluate(btn => btn === document.activeElement), "Price order is also tab order");
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if (!await unobstructed(rows.nth(i))) {
        await frame("covered-cost-" + i);
        assert.fail("Focused cost row " + (i + 1) + " is covered by the navigation");
      }
    }
    await frame("last-cost-320");
  } else {
    const slider = page.getByRole("slider", { name: "Quantity", exact: true });
    for (const [width, height] of [[1280, 720], [1024, 768], [901, 768], [1440, 900]]) {
      await page.setViewportSize({width, height});
      await orders.evaluate(el => el.scrollIntoView({block:"center", behavior:"instant"}));
      await page.waitForFunction(() => {
        const plot = document.querySelector(".cost-plot");
        return plot && Math.abs(plot.querySelector("svg").viewBox.baseVal.width - plot.clientWidth) <= 1;
      });
      await frame("chart-" + width);
      for (const choice of await sizes.all()) {
        assert(await unobstructed(choice), "The answer covers a quantity at " + width);
      }
      const panelBox = await sheet.boundingBox();
      const plotBox = await slider.boundingBox();
      assert(plotBox.x + plotBox.width < panelBox.x, "The chart runs under the answer");
      await sizes.first().tap();
      assert.equal((await verifyPrices()).quantity, Number((await sizes.first().innerText()).replaceAll(",", "")));
      await sizes.last().tap();
      assert.equal((await verifyPrices()).quantity, Number((await sizes.last().innerText()).replaceAll(",", "")));
    }
    for (const key of ["Home", "End"]) {
      await slider.press(key);
      const bound = await slider.getAttribute(key === "Home" ? "aria-valuemin" : "aria-valuemax");
      await page.waitForFunction(target => document.querySelector(".chart-hit")?.getAttribute("aria-valuenow") === target, bound);
      await slider.evaluate(el => Promise.all(el.parentElement.getAnimations({ subtree:true }).map(a => a.finished)));
      await frame("cost-" + key.toLowerCase());
      assert(await slider.evaluate(el => {
        const card = el.closest(".card");
        const edge = card.getBoundingClientRect();
        const labels = [...card.querySelectorAll(".crossover, .cost-caption b")];
        return labels.length === 2 && labels.every(label => {
          const r = label.getBoundingClientRect();
          return r.left >= edge.left && r.right <= edge.right && r.top >= edge.top && r.bottom <= edge.bottom + 1 && label.scrollWidth <= label.clientWidth + 1
            && (r.bottom <= el.getBoundingClientRect().top || r.top >= el.getBoundingClientRect().bottom);
        });
      }), "Selected cost and crossover must stay within the chart at either quantity limit");
      assert.match(await slider.getAttribute("aria-valuetext"), /selected/i);
    }
  }
  return { ...initial, quantityButtons: counts, changedQuantityMatched: true };
}

const afterPost = path => page.waitForResponse(
  res => res.request().method() === "POST" && new URL(res.url()).origin === base && pathOf(res) === path,
  { timeout: 120_000 });

async function savedPrice(file, priced) {
  const hash = createHash("sha256").update(file.buffer).digest("hex");
  assert.equal(priced.status(), 200);
  const { saved, estimates, material_class } = await priced.json();
  assert(saved?.id, "Expected a saved decision");
  assert.match(saved.id, /^[0-9A-HJKMNP-TV-Z]{26}$/);
  const stored = await context.request.get(base + "/api/proxy/cost-decisions/" + encodeURIComponent(saved.id));
  assert.equal(stored.status(), 200);
  const record = await stored.json();
  assert.equal(record.id, saved.id);
  assert.equal(record.mesh_hash, hash);
  assert.equal(record.filename, file.name);
  assert.equal(record.is_public, false);
  return { id: saved.id, hash, estimates, material: material_class, stored: record.result };
}

async function result(file, action) {
  const [measured, priced] = await Promise.all([afterPost(validate), afterPost(cost), action()]);
  assert.equal(measured.status(), 200);
  const { geometry, filename } = await measured.json();
  assert.equal(filename, file.name);
  assert.equal(geometry.is_watertight, true);
  const receipt = await savedPrice(file, priced);
  const { hash } = receipt;
  await page.waitForURL(url => url.pathname === "/app/part/" + hash);
  await page.getByText(file.name, { exact: false }).filter({ visible: true }).first().waitFor();
  await page.waitForLoadState("networkidle");
  const progress = page.getByRole("status", { name: "Checked", exact: true });
  await progress.getByText("Record saved", { exact: true }).waitFor();
  const summary = await progress.innerText();
  assert.doesNotMatch(summary, /Held on this device|same file, same result|not saved/i);
  assert.match(summary, /Prices depend on material and quantity\./);
  await fits();
  return { ...receipt, volume: geometry.volume_mm3 };
}

try {
  for (const [width, height] of [[1440, 900], [320, 568], [390, 844]]) {
    step("One tap from homepage to create account at " + width);
    await page.setViewportSize({ width, height });
    const bounds = await home();
    const login = banner.getByRole("link", { name: "Sign in", exact: true });
    assert(await login.isVisible(), "Sign in must be visible without opening navigation");
    await frame("home-" + width);
    await banner.getByRole("link", { name: "Get started" }).tap();
    await page.waitForURL(base + "/signup");
    await page.locator("#v4-signup #name").waitFor();
    await fits();
    assert.equal(await page.locator("#v4-signup #phone").count(), 0, "Do not request an optional phone number");
    await frame("signup-" + width);
    verified(bounds);
  }
  step("A missing public link offers a readable way back");
  const missing = await page.goto(base + "/missing-website-journey", { waitUntil: "networkidle" });
  assert.equal(missing.status(), 404);
  await page.getByRole("heading", { name: "We can’t find this page." }).waitFor();
  await fits();
  await frame("missing");
  await page.getByRole("link", { name: "Back to ScaleCAD" }).tap();
  await page.waitForURL(base + "/");
  await button.waitFor();
  verified();
  await home();
  await privacy();
  step("Reject a group of files or an unsupported part without sending them");
  await page.setViewportSize({ width: 320, height: 568 });
  await home();
  await button.evaluate(control => {
    const dataTransfer = new DataTransfer();
    for (const name of ["a.step", "b.stl"]) dataTransfer.items.add(new File(["cad"], name));
    control.dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }));
  });
  await page.getByRole("alert").filter({ hasText: /one file at a time/ }).waitFor();
  await select({ name: "part.stl.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
  await page.getByRole("alert").filter({ hasText: "STEP, STL or IGES" }).waitFor();
  await fits();
  assert(await page.getByRole("alert").filter({ hasText: "STEP, STL or IGES" }).evaluate(
    el => el.getBoundingClientRect().bottom <= innerHeight), "The file issue is cut off");
  await frame("invalid-320");
  verified();

  step("Keep a long multilingual file when switching accounts, and let the visitor remove it");
  const long = makePart("حامل-部品-" + "x".repeat(95) + ".stl", 30);
  await select(long);
  const filename = page.getByText(long.name, { exact: true });
  await filename.waitFor();
  await fits();
  assert(await filename.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight), "Selection is off screen");
  await frame("long-320");
  await page.getByRole("link", { name: "Have an account? Sign in" }).tap();
  await page.waitForURL(url => url.pathname === "/login");
  await filename.waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(), /free checks|visible to your team only/i);
  const access = page.getByRole("link", { name: "Who can see your files?" });
  assert.equal(await access.getAttribute("href"), "/security#who");
  await fits();
  await page.getByRole("link", { name: /Create an account/ }).tap();
  await page.waitForURL(url => url.pathname === "/signup");
  await filename.waitFor();
  verified();

  step("Before sign-up a reload forgets the file and offers a fresh choice");
  await page.reload({ waitUntil: "networkidle" });
  const recover = page.getByRole("button", { name: "Choose file again", exact: true });
  await recover.waitFor();
  assert.equal(await filename.count(), 0);
  await fits();
  await frame("recover-320");
  const pickAgain = async file => {
    const [picker] = await Promise.all([page.waitForEvent("filechooser"), recover.tap()]);
    assert.equal(picker.isMultiple(), false);
    await picker.setFiles(file);
  };
  await pickAgain({ name: "empty.step", mimeType: "model/step", buffer: Buffer.alloc(0) });
  await page.getByRole("alert").filter({ hasText: "This file is empty" }).waitFor();
  await pickAgain(long);
  await filename.waitFor();
  await page.getByRole("button", { name: "Remove", exact: true }).tap();
  await filename.waitFor({ state: "hidden" });
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await recover.count(), 0, "Explicit removal must clear the reselect message");
  assert.deepEqual(posts, []);
  verified();
  await page.setViewportSize({ width: 390, height: 844 });
  step("New visitor chooses a file on the first screen");
  await home();
  const first = makePart("Mount.stl", 30);
  await select(first);
  await page.waitForURL(base + "/signup");
  await page.getByText(first.name, { exact: true }).waitFor();
  await fits();
  assert(await page.getByRole("button", { name: "Create account", exact: true }).evaluate(
    el => el.getBoundingClientRect().bottom <= innerHeight), "Create account is off screen");
  await frame("selection");
  assert.deepEqual(posts, [], "A request was posted before the visitor submitted");
  verified({ postsBeforeSubmit: posts.length });

  step("Blocked file storage preserves the selection and sends no signup");
  await enter();
  await page.evaluate(() => {
    Object.defineProperty(indexedDB, "open", { configurable: true, value: () => {
      throw new DOMException("Storage disabled", "SecurityError");
    } });
  });
  const submit = page.getByRole("button", { name: "Create account", exact: true });
  await submit.tap();
  await page.getByText(/browser couldn.t save your file/i).first().waitFor();
  assert.equal(await page.getByText(first.name, { exact: true }).count(), 1);
  assert.deepEqual(posts, []);
  await page.evaluate(() => { delete indexedDB.open; });
  verified();

  step("Retry creates one account and saves the chosen geometry without reselecting");
  let beforeResponse;
  await page.route("**" + signup, async route => {
    try { beforeResponse = await pendingCounts(); }
    finally { await route.continue(); }
  }, { times: 1 });
  const one = await result(first, () => submit.tap());
  assert.deepEqual(beforeResponse, { accepted: false, total: 1 });
  assert.deepEqual(await pendingCounts(), { accepted: false, total: 0 });
  assert(Math.abs(one.volume - 7200) < 0.01);
  await frame("result");
  verified({ volumeMm3: one.volume, savedPrivate: true, matchedSha256: true, beforeResponse });

  step("Open the mobile result and check displayed unit costs against the estimate");
  verified(await openCosts(one, true));
  await page.setViewportSize({ width: 390, height: 844 });

  step("Returning user opens the workspace in one tap");
  await home();
  assert.equal(await page.getByRole("link", { name: /Get started|Sign in/ }).count(), 0);
  await banner.getByRole("link", { name: "Open ScaleCAD" }).tap();
  await page.waitForURL(base + "/app");
  assert.doesNotMatch(await page.locator("body").innerText(), /\b(?:try|run|check|use) (?:the |a )?sample\b/i);
  verified();

  step("A selected file survives a reload during a required phone check");
  await home();
  const second = makePart("Cover.stl", 32);
  // Add a phone requirement to this fixture. No SMS is sent. Restore the
  // account's real usage response before observing its second saved result.
  const usage = "**/api/auth/me/usage";
  await page.route(usage, async route => {
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    await route.fulfill({ response, json: { ...await response.json(), phone_verification_required: true } });
  });
  await select(second);
  const waiting = page.getByRole("region", { name: "Your part, waiting" });
  await waiting.getByText(second.name, { exact: true }).waitFor();
  await page.reload({ waitUntil: "networkidle" });
  await waiting.getByText(second.name, { exact: true }).waitFor();
  await fits();
  await frame("phone-reload");
  assert.deepEqual(await pendingCounts(), { accepted: true, total: 1 });
  assert.deepEqual(posts.filter(path => [signup, validate, cost].includes(path)), [signup, validate, cost]);
  await page.unroute(usage);
  const phoneRequests = posts.filter(path => path.startsWith("/api/proxy/account/phone/"));
  assert.deepEqual(phoneRequests, []);
  verified({ phoneRequirement: "simulated", phoneRequests: phoneRequests.length });

  step("Returning user checks a different file from the homepage");
  await page.setViewportSize({ width: 1440, height: 900 });
  const two = await result(second, () => page.reload());
  assert.deepEqual(await pendingCounts(), { accepted: false, total: 0 });
  assert.notEqual(one.id, two.id);
  assert(Math.abs(two.volume - 7680) < 0.01);
  await frame("second-result");
  verified({ volumeMm3: two.volume, savedPrivate: true, matchedSha256: true });

  step("Open the desktop result and check the second part’s unit costs");
  verified(await openCosts(two, false));

  step("Part tips open from search only when requested");
  await page.keyboard.press("Control+k");
  const help = page.getByRole("dialog", { name: "Search and commands" });
  await help.getByRole("combobox").fill("Show part tips");
  await help.getByText("Show part tips", { exact: true }).click();
  const skip = page.getByRole("button", { name: "Skip tips", exact: true });
  await skip.waitFor();
  await frame("optional-tips");
  await skip.click();
  await skip.waitFor({ state: "hidden" });
  verified();

  step("Old walkthrough links and search lead to no sample actions or extra checks");
  for (const where of ["/app?welcome=1", "/app/account/billing", "/app/check?sample=1"]) {
    const res = await page.goto(base + where, { waitUntil: "networkidle" });
    assert.equal(res.status(), 200);
    assert.equal(new URL(page.url()).pathname, new URL(where, base).pathname);
    assert.doesNotMatch(await page.locator("body").innerText(), /\b(?:run|try|use|check) (?:the |a )?sample\b|\bsample (?:part|bracket)\b/i);
    await fits();
  }
  await page.getByRole("button", { name: "Choose a file", exact: true }).first().waitFor();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Search and commands" });
  await palette.getByRole("combobox").fill("sample");
  await palette.getByText(/No matches for/).waitFor();
  await page.keyboard.press("Escape");
  await palette.waitFor({ state: "hidden" });
  assert.deepEqual(posts.filter(path => [signup, validate, cost].includes(path)), [signup, validate, cost, validate, cost]);
  assert.deepEqual(errors, []);
  verified({ accounts: 1, validations: 2, estimates: 2 });
  journey.passed = true;
} catch (error) {
  // Error payloads, page text and traces can include form data and session cookies.
  journey.failed = { type: error.name, at: error.stack?.match(/site-conversion\.mjs:\d+:\d+/g),
    endpointCounts: [signup, validate, cost].map(path => posts.filter(p => p === path).length), errors };
  console.error(journey.current, journey.failed);
  process.exitCode = 1;
}

try {
  await writeFile(new URL("evidence.json", out), JSON.stringify(journey, null, 2) + "\n");
  if (journey.passed) {
    // Keep conversion's two-file evidence intact, even if the pricing check fails.
    const start = posts.length;
    const proof = { commit, checks: [], passed: false };
    const reprice = async (file, action) => {
      const [priced] = await Promise.all([afterPost(cost), action()]);
      return savedPrice(file, priced);
    };
    try {
      await checkFinishedPrice({ page, base, proof, frame, fits, result, reprice });
      assert.deepEqual(posts.slice(start).filter(path => [signup, validate, cost].includes(path)), [validate, cost, cost]);
      assert.deepEqual(errors, []);
      proof.passed = true;
    } catch (error) {
      proof.failed = { type: error.name, at: error.stack?.match(/(?:site-conversion|first-cost)\.mjs:\d+:\d+/g) };
      if (new URL(page.url()).origin === base && /^\/app\/(check$|part\/|parts\/compare$)/.test(new URL(page.url()).pathname)) {
        await frame("finished-failure").catch(() => {});
      }
      console.error(proof.current, proof.failed);
      process.exitCode = 1;
    }
    const count = path => posts.slice(start).filter(p => p === path).length;
    proof.endpointCounts = { accounts: count(signup), validations: count(validate), estimates: count(cost) };
    await writeFile(new URL("finished-price.json", out), JSON.stringify(proof, null, 2) + "\n");
  }
} finally {
  await browser.close();
}
