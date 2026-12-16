// Exercise the real relay and worker, then change only the receipt in a disposable browser.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { expectedUnit } from "./first-cost.mjs";
import { disposable } from "./workspace-privacy.mjs";

export async function checkWorkerAnswer({ page, base, proof, frame, fits, select, unobstructed, waitForPriceAccess, file }) {
  if (base !== "http://localhost:3000" || !disposable(process.env)) throw new Error("Requires isolated conversion job");
  const jobPath = base + "/api/proxy/checks";
  async function waitForPart() {
    await page.getByText("3D from the kept source file", { exact: true }).waitFor();
    await page.locator("button.obj canvas").waitFor();
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  const get = async url => {
    const result = await page.context().request.get(url, { maxRedirects: 0 });
    assert.equal(result.status(), 200);
    return result.json();
  };
  proof.current = "A compressed file reaches the worker and opens its own saved price";
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + "/app/check", { waitUntil: "networkidle" });
  const drop = page.getByRole("group", { name: "Drop a CAD file here" });
  const compressed = { name: file.name + ".gz", mimeType: "application/gzip", buffer: gzipSync(file.buffer) };
  await select(compressed, drop.getByRole("button", { name: "Choose a file", exact: true }));
  const key = createHash("sha256").update(file.buffer).digest("hex");
  const { recordId, value: [started] } = await waitForPriceAccess(
    url => url.searchParams.get("mesh_hash") === key,
    () => Promise.all([
      page.waitForResponse(r => r.url() === jobPath && r.request().method() === "POST", { timeout: 45_000 }),
      drop.getByRole("button", { name: "Check it", exact: true }).click(),
    ]),
    "worker-access-390",
  );
  assert.equal(started.status(), 202);
  const job = await started.json();
  const upload = started.request().postDataJSON();
  assert(upload.direct_upload_id);
  assert.equal(job.upload_id, upload.direct_upload_id);
  assert(!Object.hasOwn(upload, "material_class"));
  assert.equal(job.material_class, null);
  assert.match(job.check_id, /^[A-Za-z0-9_-]+$/);
  const endpoint = jobPath + "/" + job.check_id;
  const part = "/app/part/" + key;
  await page.waitForURL(url => url.pathname === part && !!url.searchParams.get("record"), { timeout: 120_000 });
  const answer = await get(endpoint);
  assert.equal(answer.status, "done");
  assert.equal(answer.upload_id, job.upload_id);
  assert.equal(answer.material_class, null);
  assert.equal(answer.check_id, job.check_id);
  assert.equal(answer.mesh_hash, key);
  assert.equal(answer.cost_error, null);
  assert(answer.cost_decision_id && answer.analysis_id);
  assert.equal(recordId, answer.cost_decision_id);
  assert.equal(answer.part_url, part + "?record=" + answer.cost_decision_id);
  assert.deepEqual(new URL(page.url()).searchParams.getAll("record"), [answer.cost_decision_id]);
  const record = await get(base + "/api/proxy/cost-decisions/" + answer.cost_decision_id);
  assert.equal(record.mesh_hash, key);
  assert.equal(record.is_public, false);
  assert.equal(record.id, answer.cost_decision_id);
  assert.equal(record.result.material_class, "polymer");
  assert.equal(record.result.assumptions.find(item => item.name === "material_class")?.provenance, "DEFAULT");
  await page.getByRole("heading", { name: record.filename, exact: true }).waitFor();
  await fits();
  await waitForPart();
  const sheet = page.getByRole("complementary", { name: "The answer" });
  const methods = sheet.getByRole("heading", { name: "Ways to make it", exact: true });
  await methods.waitFor();
  await frame("worker-saved-390");
  assert(await sheet.evaluate(el => el === document.activeElement), "The worker should focus the confirmed answer");
  assert(await unobstructed(methods), "The worker's answer should appear without scrolling past the model");
  proof.checks.push({ name: proof.current, compressed: true, matchingHash: true, matchingRecord: true, focusedAnswer: true, accessBeforeAnswer: true, material: "default plastic" });

  const packages = base + "/api/proxy/rfq-packages";
  const transfers = [];
  const noteTransfer = request => {
    if (/\/(?:download\.zip|share)(?:\?|$)/.test(request.url())) transfers.push(request.method());
  };
  page.on("request", noteTransfer);
  try {
    for (const [width, include] of [[320, false], [1440, true]]) {
      proof.current = include ? "A buyer explicitly requests the CAD in a draft" : "A draft leaves CAD out by default";
      await page.setViewportSize({ width, height: width === 320 ? 700 : 960 });
      await page.goto(base + answer.part_url + "&lens=decide", { waitUntil: "networkidle" });
      const cad = page.getByRole("checkbox", { name: "Include the CAD file in the ZIP", exact: true });
      await cad.waitFor();
      assert.equal(await cad.isChecked(), false);
      if (include) await cad.check();
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url() === packages && r.request().method() === "POST"),
        page.getByRole("button", { name: "Build package", exact: true }).click(),
      ]);
      assert.equal(response.status(), 201);
      const body = response.request().postDataJSON();
      assert.deepEqual(body.decision_ids, [answer.cost_decision_id]);
      assert.equal(body.include_raw_cad, include);
      const { package: pkg } = await response.json();
      assert.equal(pkg.release_ready, false);
      assert.equal(pkg.live_supplier_send, false);
      assert.equal(pkg.metadata.include_cost_estimate, false);
      assert.equal(pkg.metadata.raw_cad_requested, include);
      assert.equal(pkg.raw_cad_included, include);
      const receipt = page.getByRole("status").filter({ hasText: "Draft saved." });
      await receipt.waitFor();
      assert.equal(await cad.isChecked(), false);
      assert.match(await receipt.innerText(), include ? /CAD available at build time/ : /No CAD requested/);
      assert.equal(await receipt.getByRole("link", { name: "Review package" }).getAttribute("href"), "/app/parts/packages/" + pkg.id);
      await receipt.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
      await fits();
      await frame("package-draft-" + width);
      const denied = await page.context().request.get(packages + "/" + pkg.id + "/download.zip", { maxRedirects: 0 });
      assert.equal(denied.status(), 409);
      assert.deepEqual(transfers, []);
      proof.checks.push({ name: proof.current, width, cadRequested: include, automaticTransfers: 0, draftDownload: 409 });
    }
  } finally {
    page.off("request", noteTransfer);
  }
  proof.current = "History follows the saved file’s recheck and stays put on an incomplete answer";
  await page.setViewportSize({ width: 1280, height: 900 });
  const history = base + part + "/history";
  await page.goto(history, { waitUntil: "networkidle" });
  await page.getByText(/use the saved file with today/).waitFor();
  const open = page.getByRole("link", { name: "Open the part", exact: true });
  assert.equal(await open.count(), 2);
  for (const link of await open.all()) assert.equal(await link.getAttribute("href"), answer.part_url);
  const atHundred = record.result.decision.recommendation["100"].unit_cost_usd;
  assert(atHundred > 0 && atHundred !== record.result.decision.recommendation["1"].unit_cost_usd);
  const amount = expectedUnit(atHundred);
  const decisions = page.getByRole("complementary", { name: "Decision history" });
  await decisions.getByText(amount + " a part at 100", { exact: false }).waitFor();
  await page.getByText(amount + " each at 100", { exact: false }).waitFor();
  const pricedRow = decisions.getByRole("button", { expanded: true });
  assert((await pricedRow.innerText()).includes(amount));
  assert((await pricedRow.innerText()).includes("At 100"));
  const again = page.getByRole("button", { name: "Re-check this part", exact: true });
  const recheck = base + "/api/proxy/parts/" + key + "/recheck";
  // Send back an incomplete price response once, without writing a new record.
  await page.route(recheck + "**", route => route.fulfill({ json: { saved: null } }), { times: 1 });
  await again.click();
  await page.getByRole("alert").filter({ hasText: "confirm a saved price" }).waitFor();
  assert.equal(page.url(), history);
  await frame("history-unconfirmed-1280");
  const [priced] = await Promise.all([
    page.waitForResponse(r => r.url().startsWith(recheck) && r.request().method() === "POST"),
    again.click(),
  ]);
  assert.equal(priced.status(), 200);
  assert.equal(new URL(priced.url()).searchParams.get("material_class"), "auto");
  const cost = await priced.json();
  assert.equal(cost.recheck.basis.material_class, "automatic");
  assert.equal(cost.recheck.mesh_hash, key);
  assert.equal(cost.recheck.checks_used, 0);
  assert(cost.saved?.id);
  await page.waitForURL(url => url.pathname === part && url.searchParams.get("record") === cost.saved.id);
  assert.deepEqual(new URL(page.url()).searchParams.getAll("record"), [cost.saved.id]);
  const saved = await get(base + "/api/proxy/cost-decisions/" + cost.saved.id);
  assert.equal(saved.id, cost.saved.id);
  assert.equal(saved.mesh_hash, key);
  assert.equal(saved.result.assumptions.find(item => item.name === "material_class")?.provenance, "DEFAULT");
  assert.equal(saved.is_public, false);
  await page.getByRole("heading", { name: saved.filename, exact: true }).waitFor();
  await waitForPart();
  await fits();
  await frame("history-rechecked-1280");
  proof.checks.push({ name: proof.current, missingReceiptSimulated: true, confirmedRecord: true, historyQuantity: 100, unitUsd: atHundred, checksUsed: 0 });
  await page.setViewportSize({ width: 390, height: 844 });

  proof.current = "A missing saved price never substitutes the available price for that part";
  const missed = "00000000000000000000000000";
  const reads = [];
  const watch = request => {
    if (request.url().startsWith(base + "/api/proxy/cost-decisions/")) reads.push(request.url());
  };
  page.on("request", watch);
  try {
    await page.goto(base + part + "?record=" + missed, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "Saved price unavailable" }).waitFor();
    assert(reads.length && reads.every(url => url === base + "/api/proxy/cost-decisions/" + missed));
    await fits();
    await frame("worker-missing-price-390");
    proof.checks.push({ name: proof.current, fallbackPriceReads: 0 });
  } finally {
    page.off("request", watch);
  }

  proof.current = "A simulated worker pricing failure offers this check’s measurements only";
  const summary = base + "/app/check?job=" + job.check_id;
  const requests = [];
  const observe = request => {
    if (request.url().startsWith(base + "/api/proxy/cost-decisions/") ||
        ["PUT", "POST"].includes(request.method()) && request.url().startsWith(base + "/api/proxy/")) {
      requests.push(request.method());
    }
  };
  await page.setViewportSize({ width: 320, height: 700 });
  await page.route(endpoint, route => route.fulfill({
    json: { ...answer, cost_error: "Synthetic refusal", cost_decision_id: null, part_url: null },
  }));
  page.on("request", observe);
  const measurements = page.getByRole("link", { name: "Open measurements" });
  try {
    await page.goto(summary, { waitUntil: "networkidle" });
    await page.getByRole("alert").filter({ hasText: "Pricing didn’t finish" }).waitFor();
    assert.equal(page.url(), summary);
    assert.equal(await measurements.getAttribute("href"), "/app/parts/analyses/" + answer.analysis_id);
    assert.doesNotMatch(await page.locator("main").innerText(), /Priced at|Synthetic refusal/);
    assert.deepEqual(requests, []);
    await fits();
    await frame("worker-unpriced-320");
  } finally {
    page.off("request", observe);
    await page.unroute(endpoint);
  }
  await measurements.click();
  await page.waitForURL(url => url.pathname === "/app/parts/analyses/" + answer.analysis_id);
  await page.getByText(record.filename, { exact: true }).filter({ visible: true }).first().waitFor();
  proof.checks.push({ name: proof.current, syntheticFailure: true, measurementsOpened: true, unrelatedReads: 0 });
}

// Delay only the start request so the visitor can leave before the real worker finishes.
export async function checkWorkerReturn({ page, base, proof, frame, fits, select, unobstructed, file }) {
  if (base !== "http://localhost:3000" || !disposable(process.env)) throw new Error("Requires isolated conversion job");
  proof.current = "Open a background check from Home and recover its exact answer after Retry";
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + "/app/check");
  const drop = page.getByRole("group", { name: "Drop a CAD file here" });
  await select({ name: file.name + ".gz", mimeType: "application/gzip", buffer: gzipSync(file.buffer) },
    drop.getByRole("button", { name: "Choose a file", exact: true }));
  const jobs = base + "/api/proxy/checks";
  const start = request => request.url() === jobs && request.method() === "POST";
  let resume;
  const home = new Promise(resolve => { resume = resolve; });
  const hold = async route => { await home; await route.continue(); };
  await page.route(jobs, hold);
  const leave = async () => {
    try {
      await Promise.all([
        page.waitForRequest(start, { timeout: 45_000 }),
        drop.getByRole("button", { name: "Check it", exact: true }).click(),
      ]);
      await page.getByRole("navigation", { name: "Main", exact: true }).getByRole("link", { name: "Home", exact: true }).click();
      await page.waitForURL(base + "/app");
      await drop.waitFor({ state: "detached" });
    } finally {
      resume();
    }
  };
  const [started] = await Promise.all([
    page.waitForResponse(r => start(r.request()), { timeout: 65_000 }), leave(),
  ]).finally(() => page.unroute(jobs, hold));
  assert.equal(started.status(), 202);
  const job = await started.json();
  assert.match(job.check_id, /^[a-zA-Z0-9_-]+$/);
  assert.equal(job.upload_id, started.request().postDataJSON().direct_upload_id);
  const hash = createHash("sha256").update(file.buffer).digest("hex");
  const bar = page.getByRole("region", { name: "Work in progress" });
  const open = bar.locator(`a[href^="/app/part/${hash}?record="]`);
  await open.waitFor({ timeout: 120_000 });
  const read = await page.context().request.get(jobs + "/" + job.check_id, { maxRedirects: 0 });
  assert.equal(read.status(), 200);
  const answer = await read.json();
  assert.equal(answer.status, "done");
  assert.equal(answer.check_id, job.check_id);
  assert.equal(answer.upload_id, job.upload_id);
  assert.equal(answer.mesh_hash, hash);
  assert(answer.analysis_id && answer.cost_decision_id && !answer.cost_error);
  assert.equal(answer.part_url, "/app/part/" + hash + "?record=" + answer.cost_decision_id);
  assert.equal(await open.getAttribute("href"), answer.part_url);
  assert.equal((await open.innerText()).trim(), "Open");
  await fits();
  await frame("worker-bar-390");

  const price = base + "/api/proxy/cost-decisions/" + answer.cost_decision_id;
  const unavailable = route => route.fulfill({ status: 404, json: { detail: "Synthetic missing record" } });
  await page.route(price, unavailable);
  const sheet = page.getByRole("complementary", { name: "The answer" });
  try {
    await open.click();
    await page.waitForURL(base + answer.part_url);
    await page.getByRole("heading", { name: "Saved price unavailable" }).waitFor();
    assert.equal(await sheet.count(), 0);
    await fits();
    await frame("worker-retry-390");
  } finally {
    await page.unroute(price, unavailable);
  }
  const [fetched] = await Promise.all([
    page.waitForResponse(price),
    page.getByRole("alert").getByRole("button", { name: "Retry", exact: true }).click(),
  ]);
  assert.equal(fetched.status(), 200);
  const record = await fetched.json();
  assert.equal(record.id, answer.cost_decision_id);
  assert.equal(record.mesh_hash, hash);
  assert.equal(record.is_public, false);
  await page.getByRole("heading", { name: record.filename, exact: true }).waitFor();
  const methods = sheet.getByRole("heading", { name: "Ways to make it", exact: true });
  await methods.waitFor();
  await sheet.and(page.locator(":focus")).waitFor();
  await fits();
  await frame("worker-recovered-390");
  assert(await unobstructed(methods));
  const shown = new URL(page.url());
  assert.equal(shown.origin, base);
  assert.equal(shown.pathname, "/app/part/" + hash);
  assert.deepEqual(shown.searchParams.getAll("record"), [record.id]);
  assert(await sheet.evaluate(el => el === document.activeElement));
  await page.reload();
  await methods.waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert(await sheet.evaluate(el => el !== document.activeElement), "Reload cannot claim the arrival again");
  proof.checks.push({ name: proof.current, background: true, simulatedRead: 404, openedAfterRetry: true, repeatFocus: false });
}
