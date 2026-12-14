// Disposable GitHub app only. The fixture owns one model and two sign-ins in a single browser.
// All access decisions, including the refusals, come from the real application.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const base = "http://localhost:3000";
const out = new URL("../../.gstack/qa-reports/website-redesign/workspace-privacy/", import.meta.url);
const legacy = "scalecad-part-previews";
const work = "scalecad.work.v1";
const oldLabel = "Legacy jig.stl";
const filename = "Private spacer.stl";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const desktop = { width: 1440, height: 900 };

export function disposable(env) {
  if (env.GITHUB_ACTIONS !== "true" || env.NEXT_PUBLIC_UI_V4 !== "1" ||
      !/^[0-9a-f]{40}$/.test(env.GITHUB_SHA) || !/^ci-\d+-\d+$/.test(env.E2E_RUN_ID) ||
      env.E2E_RUN_ID !== "ci-" + env.GITHUB_RUN_ID + "-" + env.GITHUB_RUN_ATTEMPT ||
      env.REDIS_URL !== "redis://localhost:6379" || env.RENDER || env.RELEASE ||
      env.NOTION_INTEGRATION_TOKEN || env.RESEND_API_KEY || env.DIRECT_UPLOAD_ORIGIN ||
      (env.API_BASE && env.API_BASE !== "http://localhost:8000")) return false;
  const db = URL.parse(env.DATABASE_URL);
  return db?.protocol === "postgresql:" && db.host === "localhost:5432" &&
    db.pathname === "/cadverify" && !db.search && !db.hash;
}

export function safeFrame(url, path, text) {
  const here = new URL(url);
  return here.origin === base && here.pathname === path && /^\/app\/part\/[a-f0-9]{64}$/.test(path) &&
    !/@|privacy-[a-f0-9]+|dash_session|bearer\s|password|token=|https?:\/\//i.test(text);
}

// Check the first response while the follow-up listener is armed. A refusal
// can stop the application before it sends the next request.
export async function expectStatus(pending, expected = 200) {
  const response = await pending;
  assert.equal(response.status(), expected);
  return response;
}

export async function assertAccount(page, email) {
  const account = page.getByRole("button", { name: /^Account:/, includeHidden: true });
  const label = await account.getAttribute("aria-label");
  assert(label?.split(",", 1)[0] === "Account: " + email, "Unexpected signed-in account");
}

export function sendsPartData(request) {
  const url = new URL(request.url());
  return request.method() === "PUT" || /multipart\/form-data/i.test(request.headers()["content-type"] ?? "") ||
    url.searchParams.has("mesh_hash") || url.href.includes("waiting.stl") ||
    (url.pathname.startsWith("/api/proxy/") && (
      !["GET", "HEAD", "OPTIONS"].includes(request.method()) ||
      url.pathname.startsWith("/api/proxy/validate") ||
      url.pathname.includes("/uploads/multipart") || /[a-f0-9]{64}/i.test(url.href)
    ));
}

async function run(browser, proof) {
  const { BoxGeometry, Mesh } = await import("three");
  const { STLExporter } = await import("three/addons/exporters/STLExporter.js");
  const bytes = new STLExporter().parse(new Mesh(new BoxGeometry(41, 20, 12)), { binary: true });
  const buffer = Buffer.from(bytes.buffer);
  const key = hash(buffer);
  const path = "/app/part/" + key;
  const part = "/api/proxy/parts/" + key;
  const source = part + "/source-status";
  const glb = part + "/preview.glb";
  const orgs = "/api/proxy/orgs";
  const validate = "/api/proxy/validate";
  const context = await browser.newContext({
    baseURL: base, viewport: desktop, locale: "en-US", reducedMotion: "reduce", serviceWorkers: "block",
  });
  let mayDelete = false;
  let pauseUpload;
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.href === base + validate && route.request().method() === "POST") await pauseUpload;
    if (route.request().method() === "DELETE") {
      if (!mayDelete || url.href !== base + part) return route.abort();
      mayDelete = false;
    }
    return url.origin === base || url.protocol === "data:" ? route.continue() : route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  // Observe attempts to open the retired DB and transient disclosures, even if later hidden.
  await page.addInitScript(({ legacy, oldLabel, filename }) => {
    const probe = window.privacyProbe = { opens: 0, stale: false, named: false, canvas: false };
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (name, ...args) {
      if (name === legacy) probe.opens++;
      return open.call(this, name, ...args);
    };
    new MutationObserver(changes => {
      for (const change of changes) {
        for (const node of change.type === "characterData" ? [change.target] : change.addedNodes) {
          if (node.matches?.("script,style") || node.parentElement?.closest("script,style")) continue;
          const text = node.textContent ?? "";
          probe.stale ||= text.includes(oldLabel) || /3D from this browser[’']s copy/.test(text);
          probe.named ||= text.includes(filename);
          probe.canvas ||= !!(node.matches?.("canvas") || node.querySelector?.("canvas"));
        }
      }
    }).observe(document, { childList: true, characterData: true, subtree: true });
  }, { legacy, oldLabel, filename });

  let errors = 0, switches = 0, previews = 0, uploads = 0;
  const pathname = r => new URL(r.url()).pathname;
  page.on("pageerror", () => errors++);
  page.on("response", r => { if (r.status() >= 500) errors++; });
  page.on("request", r => {
    if (pathname(r) === glb) previews++;
    if (r.method() !== "POST") return;
    if (pathname(r) === orgs + "/switch") switches++;
    if (pathname(r) === validate) uploads++;
  });
  const step = name => { proof.current = name; };
  const verified = evidence => proof.checks.push({ name: proof.current, ...evidence });
  const button = (name, root = page) => root.getByRole("button", { name, exact: typeof name === "string" });
  const response = (endpoint, method = "GET") => page.waitForResponse(
    r => r.request().method() === method && pathname(r) === endpoint, { timeout: 120_000 },
  );
  const get = endpoint => context.request.get(endpoint, { maxRedirects: 0 });
  async function api(endpoint, data, status = 200) {
    const r = data ? await context.request.post(endpoint, { data, headers: { origin: base }, maxRedirects: 0 }) : await get(endpoint);
    assert.equal(r.status(), status);
    return r.json();
  }
  async function visit(url) {
    const r = await page.goto(url);
    assert.equal(r.status(), 200);
    assert.equal(r.headers()["x-proofshape-build"], proof.commit);
    assert.equal(pathname(r), new URL(url, base).pathname);
  }
  async function frame(name, target) {
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator('input[type=email]:visible,input[type=password]:visible,[role=dialog][aria-label=Account]').count(), 0);
    assert(safeFrame(page.url(), path, await page.locator("body").innerText()));
    const bytes = await target.screenshot({ animations: "disabled", mask: [page.locator(".dc-dlg .mono")] });
    await writeFile(new URL(name + ".png", out), bytes);
    proof.frames.push({ name, sha256: hash(bytes) });
  }
  async function clean(denied = false) {
    await page.waitForFunction(async ({ legacy, work }) => {
      const keys = JSON.parse(localStorage.getItem(work) ?? "[]");
      return keys.every(key => typeof key === "string" && /^(stored|catalog):[A-Za-z0-9_-]+$/.test(key)) &&
        !(await indexedDB.databases()).some(db => db.name === legacy);
    }, { legacy, work });
    const probe = await page.evaluate(() => window.privacyProbe);
    assert.equal(probe.opens, 0);
    assert.equal(probe.stale, false);
    if (denied) {
      assert.equal(probe.named, false);
      assert.equal(probe.canvas, false);
      assert.equal(await page.locator("main canvas,button.obj").count(), 0);
    }
  }

  step("Isolated owner and a second workspace");
  await visit("/login");
  assert.equal((await get(orgs)).status(), 401);
  const account = () => ({ email: "privacy-" + randomUUID() + "@example.com", password: "Hw9" + randomBytes(18).toString("hex") });
  const owner = account();
  const ownerId = (await api("/api/auth/signup", owner)).user.id;
  const first = await api(orgs);
  assert.equal(first.organizations.length, 1);
  const home = first.active_org_id;
  const other = (await api(orgs, { name: "Second workshop" }, 201)).org_id;
  assert(home && other && home !== other && ownerId);
  assert.equal((await api(orgs)).active_org_id, home);
  verified({ workspaces: 2 });

  step("Tabs opened before the update must reload before starting a check");
  const olderTab = [
    ["validate", { "x-part-check-id": randomUUID() }],
    ["validate/fit", {}],
    ["validate/repair", {}],
    ["rfq-packages", {}],
    ["uploads/multipart", { "idempotency-key": "part-" + randomUUID() }],
    ["uploads/from-link", {}],
    ["catalog-runs/parts-list", {}],
    ["identity/library/onboard", {}],
    ["manifest/import", {}],
  ];
  for (const [route, markers] of olderTab) {
    // An empty request cannot create anything if this check regresses.
    const refused = await context.request.post("/api/proxy/" + route, {
      data: {}, headers: { origin: base, ...markers }, maxRedirects: 0,
    });
    assert.equal(refused.status(), 409);
    assert.equal(refused.headers()["x-scalecad-workspace-changed"], "1");
    assert.match((await refused.json()).detail.message, /reload/i);
  }
  verified({ refused: olderTab.length, status: 409, fileBytes: 0 });

  const menu = page.getByRole("dialog", { name: "Account", exact: true });
  async function chooser(from) {
    await button(/^Account:/).click();
    const choice = menu.getByRole("combobox", { name: "Active organization" });
    assert.equal(await choice.inputValue(), from);
    return choice;
  }
  step("A workspace switch waits for the current check");
  await visit("/app/check");
  const zone = page.getByRole("group", { name: "Drop a CAD file here" });
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), button("Choose a file", zone).click()]);
  await picker.setFiles({ name: filename, mimeType: "model/stl", buffer });
  // Pause only transmission. Send the original request and consume its actual response.
  const hold = Promise.withResolvers();
  pauseUpload = hold.promise;
  async function startCheck() {
    try {
      await Promise.all([page.waitForRequest(r => r.method() === "POST" && pathname(r) === validate), button("Check it", zone).click()]);
      await button("Hide progress").click();
      await (await chooser(home)).selectOption(other);
      await menu.getByRole("alert").filter({ hasText: "Wait for the check or upload" }).waitFor();
      assert.equal(switches, 0);
      assert.equal((await api(orgs)).active_org_id, home);
      const close = button("Close", menu);
      for (const size of [{ width: 320, height: 568 }, desktop]) {
        await page.setViewportSize(size);
        const inside = await menu.evaluate(node => {
          const r = node.getBoundingClientRect();
          return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
        });
        assert(inside, "Account menu exceeds the viewport at " + size.width);
        await close.click({ trial: true, timeout: 4000 });
        verified({ width: size.width, closeReachable: true });
      }
      await close.click();
      await menu.waitFor({ state: "hidden" });
      await button("Checking · Show progress").click();
      verified({ switches });
      step("One live CAD check saves its matching record and source");
    } finally {
      hold.resolve();
      pauseUpload = undefined;
    }
  }
  const [measured, priced] = await Promise.all([
    expectStatus(response(validate, "POST")),
    expectStatus(response(validate + "/cost", "POST")),
    startCheck(),
  ]);
  for (const result of [measured, priced]) {
    assert.equal(result.request().headers()["x-scalecad-workspace-id"], home);
    assert.equal(result.request().headers()["x-scalecad-account-id"], String(ownerId));
  }
  const validation = await measured.json();
  assert.equal(validation.filename, filename);
  assert(validation.geometry.is_watertight && validation.geometry.volume_mm3 > 0);
  const { saved, estimates } = await priced.json();
  assert(saved?.id && estimates.length > 0);
  const decision = "/api/proxy/cost-decisions/" + encodeURIComponent(saved.id);
  const link = path + "?record=" + encodeURIComponent(saved.id);
  const record = await api(decision);
  assert.equal(record.mesh_hash, key);
  assert.equal(record.filename, filename);
  const panel = page.getByRole("status", { name: "Checked", exact: true });
  await button("Open result", panel).click();
  await panel.waitFor({ state: "hidden" });
  await page.locator("button.obj canvas").waitFor();
  await page.getByText(/^Source file kept with the record/).first().waitFor();
  await clean();
  const original = await get(glb + "?units=mm");
  assert.equal(original.status(), 200);
  const model = await original.body();
  assert.equal(model.subarray(0, 4).toString(), "glTF");
  const faceHash = original.headers()["x-mesh-face-hash"];
  assert(faceHash && faceHash === validation.analysis_mesh_hash);
  verified({ uploads, storedPreview: 200 });

  // Recreate the old on-disk schema with the actual authorized GLB. Read it back
  // once to prove it exists, then leave the app to remove it on the next visit.
  async function seedLegacy() {
    const ok = await page.evaluate(async ({ legacy, work, oldLabel, key, faceHash, bytes }) => {
      localStorage.setItem(work, JSON.stringify([{ key: "stored:prior", href: "/app/part/" + key, label: oldLabel, state: "done", persist: true }]));
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open(legacy, 1);
        req.onupgradeneeded = () => req.result.createObjectStore("meshes", { keyPath: "hash" }).createIndex("savedAt", "savedAt");
        req.onsuccess = () => resolve(req.result);
        req.onerror = req.onblocked = () => reject(new Error("fixture"));
      });
      try {
        return await new Promise((resolve, reject) => {
          const tx = db.transaction("meshes", "readwrite");
          const store = tx.objectStore("meshes");
          const blob = new Blob([Uint8Array.from(bytes)], { type: "model/gltf-binary" });
          store.put({ hash: key, blob, faceHash, faceSpace: "analysis", filename: oldLabel, savedAt: Date.now() });
          const read = store.get(key);
          tx.oncomplete = () => resolve(read.result.blob.size === bytes.length && read.result.filename === oldLabel &&
            window.privacyProbe.opens === 1 && localStorage.getItem(work).includes(oldLabel));
          tx.onabort = () => reject(new Error("fixture"));
        });
      } finally {
        db.close();
      }
    }, { legacy, work, oldLabel, key, faceHash, bytes: [...model] });
    assert(ok);
  }
  async function switchOrg(from, to) {
    const choice = await chooser(from);
    const [changed, doc] = await Promise.all([
      expectStatus(response(orgs + "/switch", "POST")),
      page.waitForResponse(r => r.request().isNavigationRequest() && r.frame() === page.mainFrame() && pathname(r) === "/app"),
      choice.selectOption(to),
    ]);
    assert.equal(changed.request().postDataJSON().org_id, to);
    assert.equal(doc.status(), 200);
    assert.equal(doc.headers()["x-proofshape-build"], proof.commit);
    await page.waitForURL(base + "/app");
    assert.equal((await api(orgs)).active_org_id, to);
    await clean(to === other);
  }
  async function denied(name) {
    const before = previews;
    const [status, price] = await Promise.all([response(source), response(decision), visit(link)]);
    assert.equal(status.status(), 404);
    assert.equal(price.status(), 404);
    await page.getByRole("heading", { name: "Part not found" }).waitFor();
    const desk = page.getByRole("main", { name: "Decisions" });
    await desk.getByRole("heading", { name: "No record is available to this account", exact: true }).waitFor();
    assert.equal(await desk.getByRole("link", { name: "Check a part" }).getAttribute("href"), "/app/check");
    const visible = await page.locator("body").innerText();
    assert(!visible.includes(filename) && !visible.includes(oldLabel) && !visible.includes(key));
    assert.equal(await page.locator("canvas,.pv > .sheet,.rank").count(), 0);
    const refusal = await get(glb + "?units=mm");
    assert.equal(refusal.status(), 404);
    assert.match(refusal.headers()["content-type"], /application\/json/);
    for (const result of [status, price, refusal]) {
      const text = await result.text();
      assert(!text.includes(filename) && !text.includes(oldLabel));
    }
    await clean(true);
    await frame(name, desk);
    await clean(true);
    assert.equal(previews, before);
    verified({ source: 404, decision: 404, directPreview: 404, automaticPreviewRequests: 0, legacyOpens: 0 });
  }
  async function restored() {
    const [status, price, preview] = await Promise.all([
      expectStatus(response(source)), expectStatus(response(decision)), expectStatus(response(glb)), visit(link),
    ]);
    const file = await status.json();
    assert(file.kept === true && file.mesh_hash === key);
    assert.equal((await price.json()).id, saved.id);
    assert.equal(preview.headers()["x-mesh-face-space"], "analysis");
    assert.equal(preview.headers()["x-mesh-face-hash"], faceHash);
    assert.match(preview.headers()["cache-control"], /no-store/);
    assert.equal(hash(await preview.body()), hash(model));
    await page.getByRole("heading", { name: filename, exact: true }).waitFor();
    await page.getByText("3D from the kept source file", { exact: true }).waitFor();
    await page.locator("button.obj canvas").waitFor();
    await clean();
  }
  // Switch once with a file still on the review screen and once between
  // the real limit response and the final membership check.
  async function stageInAnotherTab(afterLimits) {
    const tab = await context.newPage();
    tab.setDefaultTimeout(30_000);
    tab.on("pageerror", () => errors++);
    const submissions = [];
    tab.on("request", r => {
      if (sendsPartData(r)) submissions.push(r.method());
    });
    await tab.goto("/app/check");
    const drop = tab.getByRole("group", { name: "Drop a CAD file here" });
    const [pending] = await Promise.all([tab.waitForEvent("filechooser"), button("Choose a file", drop).click()]);
    await pending.setFiles({ name: "waiting.stl", mimeType: "model/stl", buffer });
    const start = button("Check it", drop);
    await start.waitFor();
    const limits = base + "/api/proxy/uploads/capabilities?purpose=part";
    const boundGet = url => tab.waitForResponse(r => r.url() === url && r.request().method() === "GET" &&
      r.request().headers()["x-scalecad-workspace-id"] === home);
    if (afterLimits) {
      await tab.evaluate(endpoint => {
        const json = Response.prototype.json;
        Response.prototype.json = async function () {
          const body = await json.call(this);
          if (this.url === endpoint) {
            Response.prototype.json = json;
            await new Promise(resolve => { window.resumeLimits = resolve; });
          }
          return body;
        };
      }, limits);
      const [allowed] = await Promise.all([expectStatus(boundGet(limits)), start.click()]);
      assert.equal(allowed.request().headers()["x-scalecad-account-id"], String(ownerId));
      await tab.waitForFunction(() => typeof window.resumeLimits === "function");
    }
    return async change => {
      const gate = afterLimits ? "membership" : "limits";
      step("A second tab's " + change + " stops a pending file at " + gate);
      const [check] = await Promise.all([
        expectStatus(boundGet(afterLimits ? base + orgs : limits), 409),
        afterLimits ? tab.evaluate(() => window.resumeLimits()) : start.click(),
      ]);
      assert.equal(check.request().postData(), null);
      assert.equal(check.request().headers()["x-scalecad-account-id"], String(ownerId));
      assert.equal(check.headers()["x-scalecad-workspace-changed"], "1");
      const headline = tab.getByRole("heading", { name: "Your workspace changed" });
      await headline.waitFor();
      assert.equal(await tab.locator('input[type=file]').count(), 0);
      assert.deepEqual(submissions, []);
      const main = tab.locator("main");
      const message = await main.innerText();
      assert.match(message, /Check the account and organization/);
      assert.doesNotMatch(message, /@|\.stl|[0-9a-f]{20}/i);
      const name = "changed-" + change + (afterLimits ? "-after-limits" : "");
      const bytes = await main.screenshot({ animations: "disabled" });
      await writeFile(new URL(name + ".png", out), bytes);
      proof.frames.push({ name, sha256: hash(bytes) });
      const [homePage] = await Promise.all([
        tab.waitForResponse(r => r.request().isNavigationRequest() && pathname(r) === "/app"),
        button("Open Home", tab).click(),
      ]);
      assert.equal(homePage.status(), 200);
      await tab.getByTestId("home-drop").waitFor();
      assert.deepEqual(submissions, []);
      await tab.close();
      verified({ [gate]: check.status(), fileRequests: 0, reopened: true });
    };
  }

  const changingWorkspace = await stageInAnotherTab(false);
  const afterWorkspaceLimits = await stageInAnotherTab(true);
  await seedLegacy();
  await switchOrg(home, other);
  await changingWorkspace("organization");
  await afterWorkspaceLimits("organization");
  step("The other workspace loses access to the saved link and legacy copies");
  await denied("other-workspace");
  step("Returning to the original workspace reopens the authorized model");
  await switchOrg(other, home);
  await restored();
  await frame("restored", page.locator("main.world.pv"));
  verified({ source: 200, decision: 200, storedPreview: 200, matchingBytes: true, switches });

  async function signOut() {
    await button(/^Account:/).click();
    await button("Sign out", menu).click();
    const prompt = menu.getByRole("alertdialog", { name: "Sign out" });
    await page.evaluate(() => sessionStorage.setItem("scalecad.signup-phone", JSON.stringify({ phone: "+16165550142" })));
    const [r] = await Promise.all([response("/api/auth/logout", "POST"), button("Sign out", prompt).click()]);
    assert.equal(r.status(), 200);
    await page.waitForURL(base + "/login");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("scalecad.signup-phone")), null);
    assert.equal((await get(orgs)).status(), 401);
  }
  async function signOutWithOpenResult() {
    step("A returning tab removes the private result after a real sign-out");
    const tab = await context.newPage();
    tab.setDefaultTimeout(30_000);
    tab.on("pageerror", () => errors++);
    try {
      await tab.setViewportSize({ width: 320, height: 568 });
      const [modelResponse] = await Promise.all([
        expectStatus(tab.waitForResponse(r => pathname(r) === glb)), tab.goto(link),
      ]);
      assert.equal(hash(await modelResponse.body()), hash(model));
      const heading = tab.getByRole("heading", { name: filename, exact: true });
      await heading.waitFor();
      await tab.locator("button.obj canvas").waitFor();
      await seedLegacy();
      const writes = [];
      const refusals = [];
      tab.on("request", r => {
        if (!["GET", "HEAD", "OPTIONS"].includes(r.method())) writes.push(r.method());
      });
      tab.on("response", r => {
        if (r.status() === 401 && [orgs, "/api/auth/me/usage"].includes(pathname(r))) {
          const headers = r.request().headers();
          refusals.push(headers["x-scalecad-account-id"] === String(ownerId) &&
            headers["x-scalecad-workspace-id"] === home);
        }
      });
      await signOut();
      // Headless tabs can all remain visible. Reproduce foregrounding, never the denial.
      await tab.bringToFront();
      await tab.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await tab.getByRole("heading", { name: "Your session ended" }).waitFor();
      assert(refusals.includes(true));
      assert.equal(await heading.count(), 0);
      assert.equal(await tab.locator('canvas, input[type=file], .ptools').count(), 0);
      assert.equal(await tab.getByRole("button", { name: /^Account:/ }).count(), 0);
      const body = await tab.locator("body").innerText();
      assert(!body.includes(filename) && !body.includes(key) && safeFrame(tab.url(), path, body));
      assert(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      const bytes = await tab.screenshot({ animations: "disabled" });
      const name = "session-ended-320";
      await writeFile(new URL(name + ".png", out), bytes);
      proof.frames.push({ name, sha256: hash(bytes) });
      await button("Sign in again", tab).click();
      await tab.waitForURL(base + "/login");
      assert.deepEqual(writes, []);
      verified({ width: 320, matchingModelBefore: true, status: 401, removedResult: true,
        visibleAccount: false, staleWrites: 0, loginReached: true, simulatedForeground: true });
    } finally {
      await tab.close();
    }
  }
  const changingAccount = await stageInAnotherTab(false);
  const afterAccountLimits = await stageInAnotherTab(true);
  await signOutWithOpenResult();
  const secondId = (await api("/api/auth/signup", { ...account(), name: "Workshop" })).user.id;
  assert(secondId && secondId !== ownerId);
  const next = await api(orgs);
  assert.equal(next.organizations.length, 1);
  assert(next.active_org_id && ![home, other].includes(next.active_org_id));
  await page.setViewportSize({ width: 390, height: 844 });
  await changingAccount("account");
  await afterAccountLimits("account");
  step("A different sign-in in this browser cannot open the old model");
  await denied("different-account-phone");
  step("Billing cannot proceed on a different account in the same browser");
  await visit("/app");
  const { verifyBillingSwitch } = await import("./verify-billing-switch.mjs");
  const secondWorkspace = { userId: secondId, orgId: next.active_org_id };
  verified(await verifyBillingSwitch(page, secondWorkspace, async (name, screen) => {
    assert.equal(new URL(page.url()).pathname, "/app/account/billing");
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    const bytes = await screen.screenshot({ animations: "disabled" });
    await writeFile(new URL(name + ".png", out), bytes);
    proof.frames.push({ name, sha256: hash(bytes) });
  }));
  step("A checkout return keeps held files private and waits for a deliberate check");
  const { verifyHeldReturn } = await import("./verify-held-return.mjs");
  verified(await verifyHeldReturn(page, secondWorkspace,
    { userId: ownerId, orgId: home }, buffer, async (name, target) => {
      assert(!/@|privacy-|dash_session|bearer\s|password|token=|https?:\/\//i.test(await target.innerText()));
      assert(await target.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      const bytes = await target.screenshot({ animations: "disabled" });
      await writeFile(new URL(name + ".png", out), bytes);
      proof.frames.push({ name, sha256: hash(bytes) });
    }));
  await page.setViewportSize(desktop);
  await signOut();

  step("The owner deletes only the generated part and gets a completed receipt");
  assert.equal((await api("/api/auth/login", owner)).user.id, ownerId);
  assert.equal((await api(orgs)).active_org_id, home);
  await restored();
  const [summary] = await Promise.all([response(part + "/deletion-preview"), button("Delete", page.locator(".ptools")).click()]);
  assert.equal(summary.status(), 200);
  const what = await summary.json();
  assert(what.exists && what.can_delete && what.source_kept && what.mesh_hash === key && what.file_name === filename);
  assert.equal(what.will_remove.cost_records, 1);
  assert.deepEqual(what.fixed_copies, []);
  const dialog = page.getByRole("dialog", { name: "Delete this part" });
  await dialog.getByText("The stored file you uploaded").waitFor();
  await button("Delete part", dialog).click();
  mayDelete = true;
  const [removed] = await Promise.all([response(part, "DELETE"), button("Delete", dialog.getByRole("alertdialog")).click()]);
  assert.equal(removed.status(), 200);
  const result = await removed.json();
  assert(result.id && result.target === key && result.scope === "part");
  const receipt = page.getByRole("dialog", { name: "Part deletion receipt" });
  await receipt.getByRole("status").filter({ hasText: "ScaleCAD removed the part from the catalog. File cleanup is complete for active storage. Backups and earlier versions may remain." }).waitFor({ timeout: 75_000 });
  assert((await receipt.innerText()).includes(result.id));
  const persisted = await api("/api/proxy/data-deletions/" + encodeURIComponent(result.id));
  assert.equal(persisted.id, result.id);
  assert.equal(persisted.target, key);
  assert.equal(persisted.status, "done");
  assert.equal(persisted.files.state, "complete");
  assert.equal(persisted.files.final_sweep_due_at, null);
  assert(persisted.completed_at);
  assert.equal(persisted.removed.cost_records, 1);
  assert.equal(persisted.files.steps_done, persisted.files.steps_total);
  assert(persisted.files.removed > 0);
  await frame("deletion-receipt", receipt);
  verified({ status: "done", costRecordsRemoved: 1, storedFilesRemoved: persisted.files.removed });
  step("A completed deletion invalidates the saved link and warmed preview");
  await button("Done", receipt).click();
  await page.waitForURL(base + "/app/parts");
  const after = await api(part + "/deletion-preview");
  assert.equal(after.exists, false);
  assert.equal(after.already_deleted?.id, result.id);
  await denied("deleted");
  assert.equal(uploads, 1);
  assert.equal(switches, 2);
  assert.equal(errors, 0);
  proof.passed = true;
}

async function main() {
  if (!disposable(process.env)) throw new Error("Requires the isolated conversion job");
  const proof = { commit: process.env.GITHUB_SHA, checks: [], frames: [], current: "Browser setup", passed: false };
  await mkdir(out, { recursive: true });
  let browser;
  try {
    const { chromium } = await import("playwright-core");
    browser = await chromium.launch({ channel: "chrome", args: ["--no-sandbox", "--disable-dev-shm-usage", "--enable-unsafe-swiftshader"] });
    await run(browser, proof);
  } catch (error) {
    // No URLs, response bodies, credentials, user IDs, trace files or raw exception text.
    proof.failedAt = error.stack?.match(/workspace-privacy\.mjs:\d+:\d+/g) ?? [];
    console.error("Privacy check stopped during " + proof.current, proof.failedAt);
    process.exitCode = 1;
  } finally {
    await Promise.all(browser?.contexts().map(context => context.unrouteAll({ behavior: "wait" })) ?? []);
    await browser?.close();
    await writeFile(new URL("evidence.json", out), JSON.stringify(proof, null, 2) + "\n");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error("Privacy check requires the isolated conversion job and a writable proof directory.");
    process.exitCode = 1;
  });
}
