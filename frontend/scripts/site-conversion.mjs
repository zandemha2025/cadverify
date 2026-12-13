// Exercise the real site, session, checker and saved record on the disposable CI app.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { BoxGeometry, Mesh } from "three";
import { STLExporter } from "three/addons/exporters/STLExporter.js";
import { checkPublicPage } from "../../scripts/e2e/public-site-journey.mjs";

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

async function result(file, action) {
  const hash = createHash("sha256").update(file.buffer).digest("hex");
  const afterPost = path => page.waitForResponse(
    res => res.request().method() === "POST" && pathOf(res) === path, { timeout: 120_000 });
  const [measured, priced] = await Promise.all([afterPost(validate), afterPost(cost), action()]);
  assert.equal(measured.status(), 200);
  assert.equal(priced.status(), 200);
  const { geometry, filename } = await measured.json();
  assert.equal(filename, file.name);
  assert.equal(geometry.is_watertight, true);
  const { saved } = await priced.json();
  assert(saved?.id, "Expected a saved decision");
  const stored = await context.request.get(base + "/api/proxy/cost-decisions/" + encodeURIComponent(saved.id));
  assert.equal(stored.status(), 200);
  const record = await stored.json();
  assert.equal(record.id, saved.id);
  assert.equal(record.mesh_hash, hash);
  assert.equal(record.filename, file.name);
  assert.equal(record.is_public, false);
  await page.waitForURL(url => url.pathname === "/app/part/" + hash);
  await page.getByText(file.name, { exact: false }).filter({ visible: true }).first().waitFor();
  await page.waitForLoadState("networkidle");
  const progress = page.getByRole("status", { name: "Checked", exact: true });
  await progress.getByText("Record saved", { exact: true }).waitFor();
  const summary = await progress.innerText();
  assert.doesNotMatch(summary, /Held on this device|same file, same result|not saved/i);
  assert.match(summary, /Prices depend on material and quantity\./);
  await fits();
  return { id: saved.id, volume: geometry.volume_mm3 };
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
} finally {
  await writeFile(new URL("evidence.json", out), JSON.stringify(journey, null, 2) + "\n");
  await browser.close();
}
