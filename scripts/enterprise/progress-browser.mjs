// Run against a disposable production build with NEXT_PUBLIC_UI_V4=1, a local API,
// and its migrated PostgreSQL database. Seed synthetic data only.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { grantLocalPaidAccess, isLoopbackOrigin } from "../e2e/local-admin-api-key.mjs";

const require = createRequire(new URL("../../frontend/package.json", import.meta.url));
const { chromium } = require("playwright-core");
const root = fileURLToPath(new URL("../../", import.meta.url));
const { APP_URL: app, API_URL: api, DATABASE_URL: db, E2E_ARTIFACT_DIR: out } = process.env;
for (const endpoint of [app, api, db]) assert(isLoopbackOrigin(endpoint), "Disposable loopback services required");
assert(out, "Set E2E_ARTIFACT_DIR to a private output directory.");
const python = process.env.PYTHON || path.join(root, "backend/.venv/bin/python");
const fixture = JSON.parse(execFileSync(python, ["-c", `
import asyncio, base64, json, runpy, secrets, trimesh
from tests.part_type_cases import welded_frame
from tests.test_pressure_screen import _tube_mesh
f = runpy.run_path("../scripts/e2e/compare-rfq-key-fixture.py")
async def setup():
    pw = secrets.token_urlsafe(24)
    try:
        data = await f["seed"](secrets.token_hex(6), pw)
        print(json.dumps(dict(user=data["owner"]["email"], pw=pw,
            account=data["owner"]["id"], org=data["org"]["id"],
            ids=[data["decisions"][key]["id"] for key in ("A","B")],
            frame=base64.b64encode(welded_frame()).decode(),
            panel=base64.b64encode(trimesh.creation.box(extents=[20, 12, 3]).export(file_type="stl")).decode(),
            tube=base64.b64encode(_tube_mesh(100, 80, 40).export(file_type="stl")).decode())))
    finally:
        await f["eng"].dispose_engine()
asyncio.run(setup())
`], { cwd: path.join(root, "backend"), encoding: "utf8" }));
assert(await grantLocalPaidAccess(fixture.user));
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({
  baseURL: app, viewport: { width: 1440, height: 960 }, reducedMotion: "reduce",
  extraHTTPHeaders: { "x-real-ip": "192.0.2.91" },
});
page.setDefaultTimeout(30_000);
const checks = [];
const errors = [];
const screenshot = (name, mask = []) => page.screenshot({ path: path.join(out, name + ".png"), mask });
const check = (name, pass) => checks.push({ name, pass: Boolean(pass) });
page.on("pageerror", (error) => errors.push(error.name));
page.on("console", (message) => {
  if (message.type() !== "error") return;
  const resource = message.location().url;
  // The frame's touching bodies fail as a single solid. Verify its exact response below.
  if (resource === new URL("/api/proxy/validate/cost", app).href &&
      /^Failed to load resource: the server responded with a status of 400\b/.test(message.text())) return;
  // Keep access URLs and filenames out of the retained failure receipt.
  errors.push(resource ? "resource error" : "console error");
});

async function post(route, data, headers = {}) {
  const result = await page.evaluate(async ({ route, data, headers }) => {
    const res = await fetch(route, {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(data),
    });
    return { code: res.status, pkg: route.endsWith("rfq-packages") ? (await res.json()).package : null };
  }, { route, data, headers });
  assert(result.code >= 200 && result.code < 300, route + " failed HTTP " + result.code);
  return result.pkg;
}

async function packages(held) {
  const title = held ? "Held sourcing check" : "Eligible sourcing check";
  const pkg = await post("/api/proxy/rfq-packages", {
    title, decision_ids: held ? fixture.ids : fixture.ids.slice(0, 1),
  }, {
    "X-ScaleCAD-Account-ID": String(fixture.account), "X-ScaleCAD-Workspace-ID": fixture.org,
  });
  assert.equal(pkg.release_ready, !held);
  for (const v4 of [true, false]) {
    const name = (v4 ? "v4" : "legacy") + (held ? "-held" : "-eligible");
    await page.goto((v4 ? "/app/parts/packages/" : "/rfq-packages/") + pkg.id);
    const panel = v4 ? page.getByRole("complementary", { name: "The package" }) : page.locator("body");
    const zip = panel.getByRole("button", { name: "Download ZIP", exact: true });
    await zip.waitFor();
    const copy = await panel.innerText();
    await screenshot(name);
    check(name + " download availability", await zip.isDisabled() === held);
    check(name + " release instructions", /download the ZIP/i.test(copy) === !held);
    check(name + " hold reason", /Export on hold|Internal draft/i.test(copy) === held);
    if (v4) check(name + " share availability", await panel.getByRole("button", { name: "Share", exact: true }).isDisabled() === held);
    else {
      check(name + " delivery disclosure", copy.includes("Not sent by ScaleCAD"));
      const approval = panel.getByRole("columnheader", { name: /^approval when built$/i });
      check(name + " saved approval labels", copy.includes("Approved when built") && await approval.isVisible());
    }
  }
}

async function packageList() {
  await page.goto("/rfq-packages");
  for (const held of [true, false]) {
    const name = held ? "Held sourcing check" : "Eligible sourcing check";
    const row = page.getByRole("row").filter({ has: page.getByRole("button", { name, exact: true }) });
    await row.waitFor();
    check(name + " saved count", (await row.innerText()).includes("approved when built"));
    const zip = row.getByRole("button", { name: held ? "On hold" : "ZIP", exact: true });
    check(name + " list download", await zip.isDisabled() === held);
  }
  const copy = await page.locator("body").innerText();
  check("list keeps drafts internal", copy.includes("Drafts stay internal"));
  check("list explains who sends", copy.includes("ScaleCAD doesn't send packages or track replies"));
  await screenshot("legacy-list");
}

async function shareWithClipboardDenied() {
  await page.setViewportSize({ width: 1440, height: 960 });
  const hash = new URL(page.url()).pathname.split("/").at(-1);
  assert.match(hash, /^[a-f0-9]{64}$/);
  const request = (url, method = "GET") => page.evaluate(async ({ url, method }) => {
    const response = await fetch(url, { method, cache: "no-store" });
    if (!response.ok) throw Error("Cost record " + method + " failed HTTP " + response.status);
    return method === "GET" ? response.json() : null;
  }, { url, method });
  const response = await request("/api/proxy/cost-decisions?mesh_hash=" + hash);
  const rows = response.cost_decisions.filter(row => row.filename === "tube.stl");
  assert.equal(rows.length, 1);
  const record = "/api/proxy/cost-decisions/" + rows[0].id;
  assert(!rows[0].is_public);
  await page.context().grantPermissions([], { origin: app });
  const dialog = page.getByRole("dialog");
  const create = dialog.getByRole("button", { name: "Create and copy" });
  const warning = dialog.getByText(/A new link switches that one off/);
  let created = false;
  try {
    await page.getByRole("button", { name: "Share", exact: true }).first().click();
    await create.waitFor();
    check("no prior link on fresh record", !await warning.isVisible());
    const [made] = await Promise.all([
      page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === record + "/share"),
      create.click(),
    ]);
    assert(made.ok());
    created = true;
    await dialog.getByText(/Copy didn't work/).waitFor();
    const link = dialog.locator("input[readonly]");
    check("manual copy available", Boolean(await link.inputValue()));
    await page.screenshot({ path: path.join(out, "manual-copy.png"), mask: [link] });
    await dialog.getByRole("button", { name: "Done", exact: true }).click();
    check("no false clipboard confirmation", !await page.getByText(/Link copied\./).isVisible());
    await page.getByRole("navigation", { name: "Questions about this part" }).getByRole("button", { name: /^Decision/ }).click();
    await page.getByRole("button", { name: "Share a link", exact: true }).click();
    await create.waitFor();
    check("another entry point warns before replacing", await warning.isVisible());
    await screenshot("replace-link");
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  } finally {
    await page.context().clearPermissions();
    if (created) {
      await request(record + "/share", "DELETE");
      const refreshed = await request(record);
      check("creator revoked the saved link", refreshed.share_status === "off");
    }
  }
}

async function upload(part) {
  const frame = part === "frame";
  await page.goto("/app/check");
  await page.getByLabel("Choose a CAD file to check").setInputFiles({
    name: part + ".stl", mimeType: "model/stl", buffer: Buffer.from(fixture[part], "base64"),
  });
  const postResponse = (pattern) => page.waitForResponse(
    (r) => r.request().method() === "POST" && pattern.test(new URL(r.url()).pathname),
    { timeout: 120_000 },
  );
  const cost = postResponse(/^\/api\/proxy\/validate\/cost$/);
  const bodies = frame ? postResponse(/^\/api\/proxy\/parts\/[^/]+\/bodies$/) : null;
  await page.getByRole("button", { name: "Check it", exact: true }).click();
  const result = await cost;
  const data = await result.json();
  const panel = page.locator("section.prog");
  await panel.getByRole("heading", { name: "Checked", exact: true }).waitFor();
  if (frame) {
    assert.equal(result.status(), 400);
    assert.equal(data.code, "GEOMETRY_INVALID");
    const before = await panel.innerText();
    const response = await bodies;
    assert.equal(response.status(), 200);
    const details = await response.json();
    assert.equal(details.part_type.body_count, 4);
    assert.equal(details.material_basis, "weldment_default");
    assert.equal(details.material_class, "steel");
    const after = await panel.innerText();
    await screenshot("frame-progress");
    check("multi-body progress reports measured bodies", /4 closed bodies/.test(after));
    check("multi-body progress never claims a single-part price", !/Priced in plastic|Each body checked/i.test(before + after));
    check("multi-body progress points to the body breakdown", /body by body/i.test(after));
    await panel.getByRole("button", { name: "Open result", exact: true }).click();
    await page.getByText(/Priced in steel by default/).first().waitFor();
    await screenshot("frame-breakdown");
    const lot = details.weldment.breakdown.totals["100"];
    assert.equal(lot.unit_cost_usd, 27.75);
    assert.equal(lot.confidence.point_usd, 27.75);
    assert.equal(lot.batch_cost_usd, 2774.64);
    assert.equal(lot.confidence.validated, false);
    await page.locator(".gh").filter({ hasText: "Frames" }).getByRole("button", { name: "100", exact: true }).click();
    const order = page.locator(".ln").filter({ hasText: "Order for 100" });
    await order.scrollIntoViewIfNeeded();
    check("frame order uses unrounded prices", (await order.innerText()).includes("$2,774.64"));
    check("per-frame estimate for 100", await page.getByText("$27.75", { exact: true }).first().isVisible());
    const exclusions = await page.locator(".ln").filter({ hasText: "Not priced" }).innerText();
    check("frame exclusions", exclusions.includes("edge prep") && exclusions.includes("finishing"));
    check("no calibration claim", await page.getByText("Uncalibrated fabrication estimate", { exact: true }).isVisible());
    await screenshot("frame-100");
  } else {
    assert.equal(result.status(), 200);
    assert.equal(data.material_class, "polymer");
    assert(data.estimates.length > 0);
    check("single-part pricing remains visible", /Priced in plastic/.test(await panel.innerText()));
    await screenshot("single-progress");
    await panel.getByRole("button", { name: "Open result", exact: true }).click();
  }
}

// Use the same panel for both answers. Gzip sends even this small fixture
// through the multipart upload, the queued worker and the persisted decision.
async function storedPanel(pickPlastic) {
  const name = pickPlastic ? "stored polymer" : "stored automatic";
  await page.setViewportSize(pickPlastic ? { width: 1440, height: 960 } : { width: 390, height: 844 });
  await page.goto("/app/check");
  await page.getByLabel("Choose a CAD file to check").setInputFiles({
    name: pickPlastic ? "panel.stl.gz" : "لوحة-候補-" + "panel-".repeat(12) + "sample.stl.gz",
    mimeType: "application/gzip", buffer: gzipSync(Buffer.from(fixture.panel, "base64")),
  });

  // Give the user time to answer. Continue the original request without
  // modifying any headers, payloads or responses.
  const gate = Promise.withResolvers();
  await page.route("**/api/proxy/uploads/multipart", async route => {
    await gate.promise;
    await route.continue();
  }, { times: 1 });
  let submitted;
  try {
    await page.getByRole("button", { name: "Check it", exact: true }).click();
    const group = page.getByRole("radiogroup", { name: "Material class" });
    const auto = group.getByRole("radio", { name: "Automatic", exact: true });
    const plastic = group.getByRole("radio", { name: "Plastic", exact: true });
    await auto.waitFor();
    check(name + " starts automatic", await auto.isChecked() && !await plastic.isChecked());
    await plastic.click();
    check(name + " accepts plastic", await plastic.isChecked() && !await auto.isChecked());
    if (!pickPlastic) await plastic.press("ArrowLeft");
    const selected = pickPlastic ? plastic : auto;
    await selected.scrollIntoViewIfNeeded();
    check(name + " selection fits viewport", await selected.isChecked() && await group.evaluate(el =>
      [...el.querySelectorAll("button")].every(button => {
        const box = button.getBoundingClientRect();
        return box.width > 0 && box.left >= 0 && box.right <= document.documentElement.clientWidth + 1;
      })));
    await screenshot(pickPlastic ? "stored-polymer" : "stored-automatic");
    submitted = page.waitForResponse(r => r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/api/proxy/checks", { timeout: 90_000 });
  } finally {
    gate.resolve();
  }
  const response = await submitted;
  assert.equal(response.status(), 202);
  const payload = response.request().postDataJSON();
  const job = await response.json();
  check(name + " submits expected choice", pickPlastic
    ? payload.material_class === "polymer" && job.material_class === "polymer"
    : !Object.hasOwn(payload, "material_class") && job.material_class === null);
  await page.waitForURL(url => /^\/app\/part\/[a-f0-9]{64}$/.test(url.pathname) && url.searchParams.has("record"), { timeout: 120_000 });
  await page.getByRole("navigation", { name: "Questions about this part" }).waitFor();
  const { completed, decision } = await page.evaluate(async checkId => {
    const read = async route => {
      const res = await fetch("/api/proxy/" + route, { cache: "no-store" });
      if (!res.ok) throw Error("Stored check evidence returned HTTP " + res.status);
      return res.json();
    };
    const completed = await read("checks/" + encodeURIComponent(checkId));
    if (!completed.cost_decision_id) throw Error("Worker did not save its cost decision");
    const decision = await read("cost-decisions/" + encodeURIComponent(completed.cost_decision_id));
    return { completed, decision };
  }, job.check_id);
  const opened = new URL(page.url());
  check(name + " checks uploaded file", completed.status === "done" && completed.source === "upload" &&
    completed.mesh_hash === decision.mesh_hash && opened.pathname === "/app/part/" + completed.mesh_hash &&
    completed.cost_decision_id === decision.id && completed.part_url === opened.pathname + "?record=" + decision.id &&
    opened.searchParams.getAll("record").length === 1 && opened.searchParams.get("record") === decision.id &&
    completed.timings_ms?.pricing >= 0);
  const result = decision.result;
  const origin = result.assumptions.find(a => a.name === "material_class")?.provenance;
  const sheet = result.estimates.some(e => e.process === "sheet_metal");
  if (pickPlastic) {
    check("stored polymer persists USER pricing", result.material_class === "polymer" && origin === "USER" && !result.material_inference);
    check("stored polymer excludes metal stock", result.estimates.length > 0 && !sheet && result.routing?.material_hint === "polymer");
  } else {
    check("stored automatic persists DEFAULT pricing", result.material_class === "aluminum" && origin === "DEFAULT");
    check("stored automatic uses sheet inference", sheet && result.material_inference?.material_class === "aluminum");
  }
  await screenshot(pickPlastic ? "stored-polymer-result" : "stored-automatic-result");
}

// Where the view bar is fixed, start with the field behind it.
async function keyboardReturn(width) {
  await page.setViewportSize({width, height: width === 320 ? 673 : 844});
  const views = page.getByRole("navigation", {name: "Questions about this part"});
  const decision = /^Decision/;
  for (const [view, label, value] of [
    [/^Specs/, /^Medium$/, "候補 · عينة · Probe"],
    [decision, /^Why, and what would change it/, "Check the site before accepting. ".repeat(4)],
  ]) {
    await views.getByRole("button", {name: view}).click();
    // On narrow screens Decision moves focus to the answer on the next frame.
    if (view === decision && width <= 900) {
      await page.getByRole("complementary", { name: "The answer", exact: true }).and(page.locator(":focus")).waitFor();
    }
    const field = page.getByLabel(label);
    await field.fill(value);
    await page.keyboard.press("Shift+Tab");
    await field.evaluate((el) => {
      const bar = document.querySelector(".dial");
      if (getComputedStyle(bar).position === "fixed") {
        window.scrollBy({top: el.getBoundingClientRect().bottom - bar.getBoundingClientRect().bottom, behavior: "instant"});
      }
    });
    await page.keyboard.press("Tab");
    const visible = await field.evaluate(async el => {
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      const box = el.getBoundingClientRect();
      return document.activeElement === el && [0.08, 0.5, 0.92].every(y =>
        el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height * y)));
    });
    check(width + " " + view.source + " keyboard return keeps the full field readable", visible);
    check(width + " " + view.source + " retains draft", await field.inputValue() === value);
    if (!visible || width === 320 || (width === 390 && view === decision)) {
      await screenshot("focus-" + width + "-" + view.source.slice(1), [
        page.getByText(fixture.user), page.getByRole("button", { name: /^Account:/ }),
      ]);
    }
  }
}

async function mobileResult(width) {
  await page.setViewportSize({width, height: width === 320 ? 673 : 844});
  await page.getByRole("navigation", {name: "Questions about this part"}).getByRole("button", {name: /^Specs/}).click();
  const panel = page.getByRole("region", {name: "Pressure wall screen"});
  if (await panel.locator(":scope > details").getAttribute("open") === null) {
    await panel.getByText("Enter a rated pressure and grade").click();
  }
  const run = panel.getByRole("button", {name: "Screen stored CAD"});
  const rated = panel.getByLabel("Rated pressure, bar");
  const grade = panel.getByLabel("Declared grade");
  const units = panel.getByLabel("STL source units");
  await rated.fill("300");
  await units.selectOption("mm");
  await grade.selectOption("");
  check(width + " missing grade held", await run.isDisabled());
  await grade.selectOption({ label: "316L" });
  await units.selectOption("");
  check(width + " missing STL units held", await run.isDisabled());
  await units.selectOption("mm");
  await rated.fill("0");
  check(width + " invalid input held", await run.isDisabled());
  await rated.fill("300");
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname.endsWith("/pressure-screen") && r.request().method() === "POST"),
    run.click(),
  ]);
  assert.equal(response.status(), 200);
  const trial = await response.json();
  assert.equal(trial.review_status, "unreviewed");
  check(width + " referral cannot approve", trial.referral_required === true && trial.issue.code === "PRESSURE_SCREEN_UNAVAILABLE"
    && trial.issue.required_value == null && trial.review_gaps.includes("independent_review"));
  check(width + " geometry survived referral", trial.issue.measurement_unit === "mm" && trial.issue.measured_value > 0);
  const status = panel.getByRole("status");
  await status.getByText("Specialist review required").waitFor();
  check(width + " unreviewed geometry with no verdict", /unreviewed/.test(await status.innerText())
    && !/Measured (above|below)|PASS|FAIL/.test(await status.innerText()));
  const visible = await status.evaluate(async el => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const box = el.getBoundingClientRect();
    return [0.05, 0.5, 0.95].every(y =>
      el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height * y)));
  });
  check(width + " unreviewed result clear of setup and navigation", visible);
  await screenshot("pressure-" + width);
  const gaps = status.locator("summary");
  await gaps.focus();
  await page.keyboard.press("Enter");
  const items = status.getByRole("listitem");
  check(width + " exposes the same missing evidence by keyboard",
    JSON.stringify(await items.allTextContents()) === JSON.stringify(trial.review_gaps.map(k => k.replaceAll("_", " "))));
  await page.keyboard.press("Enter");
  await rated.fill("301");
  check(width + " changing input clears prior geometry", !(await status.innerText()).trim());
}

try {
  await page.goto("/login");
  await post("/api/auth/login", { email: fixture.user, password: fixture.pw });
  await packages(true);
  await packages(false);
  await packageList();
  await upload("frame");
  await upload("tube");
  const skip = page.getByRole("button", {name: "Skip tips", exact: true});
  assert.equal(await skip.count(), 0, "Tips should wait until the visitor asks");
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", {name: "Search and commands"});
  await palette.getByRole("combobox").fill("Show part tips");
  await palette.getByText("Show part tips", {exact: true}).click();
  await skip.click();
  await page.getByRole("complementary", {name: "Your shop"}).waitFor();
  for (const width of [320, 390]) await mobileResult(width);
  for (const width of [320, 390, 768, 1280, 1440]) await keyboardReturn(width);
  await shareWithClipboardDenied();
  for (const pickPlastic of [true, false]) {
    try {
      await storedPanel(pickPlastic);
    } catch (error) {
      await screenshot(pickPlastic ? "stored-polymer-failed" : "stored-automatic-failed").catch(() => {});
      throw error;
    }
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(checks.filter((item) => !item.pass), []);
  console.log(checks.length + " browser assertions passed");
} finally {
  await writeFile(path.join(out, "progress.json"), JSON.stringify({ checks, errors }, null, 2));
  await browser.close();
}
