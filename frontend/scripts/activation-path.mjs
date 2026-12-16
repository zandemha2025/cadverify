// Only for a disposable CI stack. Exercise the bundled SDK and intercept every
// destination in the browser. The runner retains counts, never account or event bodies.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { BoxGeometry, Mesh } from "three";
import { STLExporter } from "three/addons/exporters/STLExporter.js";
import { decodeEvents, verifyConversion } from "./activation-events.mjs";

const commit = process.env.GITHUB_SHA;
assert(process.env.GITHUB_ACTIONS === "true" && /^[0-9a-f]{40}$/.test(commit));
assert(new URL(process.env.DATABASE_URL).hostname === "localhost");
assert(process.env.NEXT_PUBLIC_UI_V4 === "1");
const out = new URL("../../.gstack/qa-reports/website-redesign/measurement/", import.meta.url);
await mkdir(out, { recursive: true });

const listener = createServer().listen(0, "127.0.0.1");
await once(listener, "listening");
const { port } = listener.address();
await new Promise(resolve => listener.close(resolve));
const base = "http://127.0.0.1:" + port;
const project = "phc_CIOnly" + randomBytes(18).toString("hex");
const env = {
  PATH: process.env.PATH, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1",
  NEXT_PUBLIC_BUILD_SHA: commit, PROOFSHAPE_BUILD_ID: commit, NEXT_PUBLIC_UI_V4: "1",
  API_BASE: "http://127.0.0.1:8000", AUTH_MODE: "password", PUBLIC_PASSWORD_SIGNUP_ENABLED: "1",
  ENTERPRISE_PROCESSORS: "on", ENTERPRISE_RESTRICTED: "0", POSTHOG_PROJECT_TOKEN: project,
};
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start",
  "--hostname", "127.0.0.1", "--port", String(port)], {
  cwd: new URL("..", import.meta.url), env, stdio: "ignore",
});
const report = { commit, passed: false, stage: "Start the isolated web process" };
const events = [];
const counted = new Set(["$pageview", "site_create_account_clicked", "$identify", "signup_completed",
  "account_context_synced", "saved_part_result_ready", "saved_part_result_opened"]);
const seen = name => events.some(e => e.event === name);
const faults = new Set();
let sinks = 0;
let browser;

async function waitForEvent(name) {
  for (let i = 0; i < 120 && !seen(name) && !faults.size; i++) await delay(125);
  assert(!faults.size, "Unexpected telemetry request");
  assert(seen(name), "Missing " + name);
}

async function isolate(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin === base) return route.continue();
  if (!["us.i.posthog.com", "us-assets.i.posthog.com"].includes(url.hostname)) {
    faults.add("unexpected destination");
    return route.abort("blockedbyclient");
  }
  sinks++;
  const headers = {
    "access-control-allow-origin": base, "access-control-allow-credentials": "true",
    "access-control-allow-headers": request.headers()["access-control-request-headers"] || "content-type",
    "access-control-allow-methods": "GET, POST, OPTIONS",
  };
  if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
  if (/^\/(?:i\/v0\/)?(?:e|batch)\/?$/.test(url.pathname)) {
    try {
      const payload = decodeEvents(request.postDataBuffer());
      if (payload.some(e => e.properties.token !== project)) faults.add("wrong project");
      events.push(...payload);
    } catch {
      faults.add("unreadable SDK request");
    }
    return route.fulfill({ headers, json: { status: 1 } });
  }
  if (/^\/s\//.test(url.pathname)) faults.add("unexpected recording");
  if (request.resourceType() === "script") return route.fulfill({ headers, contentType: "text/javascript", body: "" });
  return route.fulfill({ headers, json: { flags: {}, featureFlags: {}, sessionRecording: false, surveys: [] } });
}

try {
  let ready = false;
  for (let i = 0; i < 120 && !ready; i++) {
    assert(server.exitCode === null, "Isolated process exited");
    const res = await fetch(base + "/login", { redirect: "manual" }).catch(() => null);
    ready = res?.ok === true;
    await res?.body?.cancel();
    if (!ready) await delay(125);
  }
  assert(ready, "Isolated login unavailable");
  browser = await chromium.launch({ channel: "chrome", args: [
    "--no-sandbox", "--disable-dev-shm-usage", "--enable-unsafe-swiftshader", "--disable-background-networking",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
  ] });
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 390, height: 844 }, hasTouch: true });
  await context.route("**/*", isolate);
  await context.routeWebSocket("**/*", socket => socket.close());
  await context.addInitScript(() => {
    document.addEventListener("focusin", event => {
      if (event.target.getAttribute?.("aria-label") === "The answer")
        window.firstAnswerFocus ??= Date.now();
    }, true);
  });
  const page = await context.newPage();
  page.setDefaultTimeout(25000);
  const button = (root, name) => root.getByRole("button", { name, exact: true });
  const path = res => new URL(res.url()).pathname;
  const post = endpoint => page.waitForResponse(res =>
    path(res) === endpoint && res.request().method() === "POST", { timeout: 120000 });

  report.stage = "Enable product analytics only";
  const initial = await page.goto(base + "/", { waitUntil: "networkidle" });
  assert(initial.ok() && initial.headers()["x-proofshape-build"] === commit, "Wrong web build");
  await button(page, "Privacy choices").tap();
  const dialog = page.getByRole("dialog", { name: "Privacy choices" });
  await dialog.getByRole("checkbox", { name: /Product analytics/ }).check();
  const save = button(dialog, "Save choices");
  await save.evaluate(element => element.addEventListener("click", () => {
    window.analyticsConsentAt = Date.now();
  }, { capture: true, once: true }));
  report.beforeConsent = sinks;
  assert(!report.beforeConsent && !events.length && !faults.size, "Requests before consent");
  await save.tap();
  const consentedAt = await page.evaluate(() => window.analyticsConsentAt);
  const choices = await page.evaluate(() => JSON.parse(localStorage.getItem("scalecad_privacy_choices_v3")));
  assert(choices?.analytics && !choices.visitors && !choices.recordings, "Wrong choices persisted");
  await waitForEvent("$pageview");

  report.stage = "Create a password account from the signed-out homepage";
  await page.getByRole("main").getByRole("link", { name: "Create account", exact: true }).first().tap();
  await page.waitForURL(base + "/signup");
  const email = "proof-" + randomUUID() + "@example.com";
  const password = "U8!" + randomBytes(14).toString("hex");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  const profiles = [];
  page.on("response", response => {
    if (response.url() === base + "/api/auth/profile" && response.request().method() === "POST") profiles.push(response);
  });
  const [created, membership] = await Promise.all([
    post("/api/auth/signup"),
    page.waitForResponse(res => path(res) === "/api/proxy/orgs" && res.request().method() === "GET"),
    button(page, "Create account").tap(),
  ]);
  assert(created.ok() && membership.ok(), "Account handoff did not complete");
  assert(created.request().postDataJSON().analytics_consent === true, "Signup lost the choice");
  const id = membership.request().headers()["x-scalecad-account-id"];
  assert(/^[1-9][0-9]*$/.test(id), "Missing account binding");
  await page.waitForURL(base + "/app");
  await page.getByRole("heading", { name: "Check your first part" }).waitFor();

  report.stage = "Check a private file without counting an unopened result";
  const mesh = new Mesh(new BoxGeometry(33, 19, 14));
  const buffer = Buffer.from(new STLExporter().parse(mesh, { binary: true }).buffer);
  const hash = createHash("sha256").update(buffer).digest("hex");
  const name = "confidential-" + randomUUID() + ".stl";
  const input = page.getByTestId("home-drop").locator('input[type="file"]');
  await input.evaluate(element => element.addEventListener("change", () => {
    if (element.files?.length === 1) window.firstSelection = Date.now();
  }, { capture: true, once: true }));
  const [validation, cost] = await Promise.all([
    post("/api/proxy/validate"), post("/api/proxy/validate/cost"),
    input.setInputFiles({ name, mimeType: "model/stl", buffer }),
  ]);
  assert(validation.ok() && cost.ok(), "Check or pricing failed");
  const saved = (await cost.json()).saved?.id;
  assert(/^[0-9A-HJKMNP-TV-Z]{26}$/.test(saved), "No saved record");
  // The browser owns the Secure session on loopback. Playwright’s HTTP client
  // omits it on numeric hosts, and this check must exercise the visitor’s session.
  const matches = await page.evaluate(async ({ saved, hash, name }) => {
    const response = await fetch("/api/proxy/cost-decisions/" + encodeURIComponent(saved), {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!response.ok) return false;
    const record = await response.json();
    return record.mesh_hash === hash && record.filename === name && record.id === saved && record.is_public === false;
  }, { saved, hash, name });
  assert(matches, "Missing, public or unrelated record");
  const panel = page.getByRole("status", { name: "Checked", exact: true });
  await panel.getByText("Record saved", { exact: true }).waitFor();
  await waitForEvent("saved_part_result_ready");
  assert(!seen("saved_part_result_opened"), "Counted a result before opening it");
  report.unopenedResultsCounted = 0;

  report.stage = "Verify the delivered events against the matching focused answer";
  const show = button(panel, "Open result");
  await show.evaluate(element => element.addEventListener("click", event => {
    if (event.isTrusted && window.firstAnswerFocus === undefined) window.answerRequested = Date.now();
  }, { capture: true, once: true }));
  await show.tap();
  await page.waitForURL(url => url.pathname === "/app/part/" + hash);
  const answer = page.getByRole("complementary", { name: "The answer" });
  await answer.getByRole("heading", { name: "Ways to make it", exact: true }).waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "The answer");
  const actions = await page.evaluate(() => ({
    selectedAt: window.firstSelection, requestedAt: window.answerRequested, focusedAt: window.firstAnswerFocus,
  }));
  await Promise.all([waitForEvent("account_context_synced"), waitForEvent("saved_part_result_opened")]);
  assert(profiles.some(response => response.ok()) && profiles.every(response =>
    response.request().headers()["x-scalecad-account-id"] === id &&
    response.request().postDataJSON()?.analytics_consent === true), "Profile did not confirm consent for this account");
  const opened = events.find(e => e.event === "saved_part_result_opened");
  assert(opened.properties.distinct_id === "scalecad-user-" + id, "Result belongs to another account");
  // Navigate normally to flush any queued events before checking duplicates.
  await page.goto(base + "/app", { waitUntil: "networkidle" });
  assert(!faults.size, "Untrusted or unreadable request");
  report.signals = verifyConversion(events, [email, password, name, hash, saved], { base, consentedAt, ...actions });
  report.stage = "Checked the join and excluded private values";
  report.passed = true;
} catch (error) {
  report.failure = error instanceof assert.AssertionError && !error.generatedMessage ? error.message : error.name;
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (server.exitCode === null) {
    const exited = once(server, "exit");
    server.kill("SIGTERM");
    await exited;
  }
  report.seen = Object.fromEntries([...counted].map(key => [key, events.filter(e => e.event === key).length]));
  report.faults = [...faults];
  if (faults.size) {
    report.passed = false;
    process.exitCode = 1;
  }
  await writeFile(new URL("receipt.json", out), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
}
