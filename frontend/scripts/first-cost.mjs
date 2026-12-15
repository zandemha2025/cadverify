import assert from "node:assert/strict";
import { checkBuyerReplies, submitReply } from "./buyer-replies.mjs";
import { execFileSync } from "node:child_process";

const quantity = 10_000;
// Derive expected text from the saved amounts, independently of the product formatter.
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 6 });
export { money as expectedUnit };
function money(value) {
  assert(Number.isFinite(value));
  return dollars.format(value);
}
const button = (root, name) => root.getByRole("button", { name, exact: true });

// Only the read may retry a connection reset. A redirect or an HTTP error
// still fails the capture, and the original upload and price stay untouched.
export async function readSavedDecision(request, base, id) {
  assert.match(id, /^[0-9A-HJKMNP-TV-Z]{26}$/);
  let response;
  try {
    response = await request.get(base + "/api/proxy/cost-decisions/" + id, { maxRedirects: 0, maxRetries: 1 });
  } catch (cause) {
    // The full Playwright log can include request headers. Retain only a known category.
    const first = String(cause?.message ?? "").split("\n", 1)[0];
    const code = first.match(/\b(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE)\b/)?.[1];
    const error = new Error("Could not read the saved decision");
    error.name = "SavedDecision" + (code ?? (/socket hang up/i.test(first) ? "Reset" : "TransportError"));
    throw error;
  }
  assert.equal(response.status(), 200);
  const record = await response.json();
  assert.equal(record.id, id);
  assert.equal(record.is_public, false);
  return record;
}

function slottedBlock() {
  const buffer = execFileSync(".venv/bin/python", ["-c", [
    "import sys",
    "from tests.test_mechanical_disconnects import _undercut_block",
    "sys.stdout.buffer.write(_undercut_block().export(file_type='stl'))",
  ].join("\n")], {
    cwd: new URL("../../backend/", import.meta.url), timeout: 30_000, maxBuffer: 1024 * 1024,
    env: { PATH: process.env.PATH, PYTHONDONTWRITEBYTECODE: "1" }, stdio: ["ignore", "pipe", "pipe"],
  });
  assert(buffer.length > 84 && buffer.length === 84 + 50 * buffer.readUInt32LE(80), "Expected a binary STL");
  return { name: "Desk organizer — T-slot.stl", mimeType: "model/stl", buffer };
}

// Check the saved line amounts independently of the UI's route ranking.
// The legacy fixture predates operation registers.
export function finishedEstimate(row) {
  if (!Number.isFinite(row.unit_cost_usd) || row.unit_cost_usd <= 0 ||
      row.environment_excluded || row.spec_excluded || row.finish_machining_excluded) return false;
  if (row.route_complete !== undefined && row.route_complete !== true) return false;
  if (row.missing_operations !== undefined && (!Array.isArray(row.missing_operations) || row.missing_operations.length)) return false;
  if (!Object.hasOwn(row, "operation_scope")) return true;
  const scope = row.operation_scope;
  return row.route_complete === true && scope?.output === "finished_part" &&
    Array.isArray(scope.required) && scope.required.length > 0 && scope.required.every(name => {
      const amount = row.line_items?.[name];
      return typeof name === "string" && name.trim() && Number.isFinite(amount) && amount >= 0;
    });
}

// Independent of the UI ranking code. A missing or no-longer-cheaper blank
// cannot demonstrate the regression, even if the screen shows a mill price.
export function expectedPrices({ material, estimates, stored }) {
  assert.equal(material, "aluminum");
  assert.equal(stored.material_class, material);
  const rows = estimates.filter(row => row.quantity === quantity);
  function route(process) {
    const matches = list => list.filter(row => row.process === process && row.quantity === quantity);
    const found = matches(rows);
    assert.equal(found.length, 1);
    const [row] = found;
    const reopened = process === "investment_casting"
      ? { ...row, route_complete: false, missing_operations: ["finish_machining"] }
      : row;
    assert.deepEqual(matches(stored.estimates), [reopened]);
    assert(Number.isFinite(row.unit_cost_usd) && row.unit_cost_usd > 0);
    assert(!row.environment_excluded && !row.spec_excluded);
    return row;
  }
  const blank = route("investment_casting");
  const mill = route("cnc_3axis");
  const omitted = blank.finish_machining_excluded;
  assert(Number.isFinite(omitted?.per_part_usd) && omitted.per_part_usd > 0);
  assert(Number.isFinite(omitted.once_usd) && omitted.once_usd >= 0);
  assert(blank.unit_cost_usd < mill.unit_cost_usd && money(blank.unit_cost_usd) !== money(mill.unit_cost_usd));
  const workable = rows.filter(row => row.dfm_ready === true && row.dfm_verdict !== "fail" &&
    !row.dfm_blockers?.length && finishedEstimate(row));
  assert(workable.includes(mill));
  assert.equal(mill.unit_cost_usd, Math.min(...workable.map(row => row.unit_cost_usd)));
  return { quantity, investmentBlankUsd: blank.unit_cost_usd, millingUsd: mill.unit_cost_usd };
}

async function checkMillingEvidence({ sheet, metal, decision, frame, fits }) {
  const count = decision ? 100 : quantity;
  const lot = count.toLocaleString("en-US");
  const evidence = [];
  for (const axes of [3, 5]) {
    const process = "cnc_" + axes + "axis";
    const name = axes + "-axis milling";
    const rows = metal.stored.estimates.filter(e => e.process === process && e.quantity === count);
    assert.equal(rows.length, 1);
    const [{ material, unit_cost_usd: unitUsd, confidence }] = rows;
    const { low_usd: lowUsd, high_usd: highUsd } = confidence;
    assert.equal(confidence.method, "assumption-band");
    assert(lowUsd < unitUsd && unitUsd < highUsd && !confidence.validated);
    const range = money(lowUsd) + "–" + money(highUsd);
    const choice = decision
      ? sheet.getByRole("radio", { name: /^Make outside/ }).filter({ hasText: name })
      : sheet.locator(".rank").getByRole("button", { name: new RegExp("^" + name) });
    await choice.click();
    assert.equal(await choice.getAttribute(decision ? "aria-checked" : "aria-pressed"), "true");
    assert.equal(await choice.locator(".c.num").innerText(), money(unitUsd));
    const toggle = sheet.getByRole("button", { name: /^How sure is this/ });
    const summary = await toggle.innerText();
    assert(summary.includes("Shape from your file") && summary.includes("Typical cost assumptions"));
    assert(summary.includes("Assumed range " + range), name + " expected " + range + " in " + summary);
    if (decision) {
      const headline = sheet.locator(".top:visible .fig").filter({ hasText: "Estimate per part at " + lot });
      assert.equal(await headline.locator("b").innerText(), money(unitUsd));
      assert.equal(await headline.locator("small").innerText(), name + " · " + material);
      assert(summary.includes(name) && summary.includes(material));
      assert(summary.includes(money(unitUsd) + " each at " + lot));
    } else {
      const headline = sheet.locator(".fig").filter({ hasText: "Price each" });
      assert.equal(await headline.locator("b").innerText(), money(unitUsd));
      assert((await headline.innerText()).includes(range));
      const lines = sheet.locator(".gh").filter({ hasText: "Where the " + money(unitUsd) + " comes from, at " + lot });
      assert.match(await lines.innerText(), /Typical cost assumptions/);
      assert.doesNotMatch(await sheet.innerText(), /0 of \d+ (?:inputs )?from your file or shop/);
    }
    await toggle.click();
    const detail = sheet.locator(".sure-d:visible");
    await detail.waitFor();
    assert((await detail.innerText()).includes(range + " · Based on cost assumptions"));
    if (axes === 5) {
      assert.equal(await toggle.getAttribute("aria-controls"), await detail.getAttribute("id"));
      await detail.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
      await fits();
      await frame(decision ? "finished-decision-evidence-320" : "finished-cost-evidence-1440");
    }
    await toggle.click();
    await detail.waitFor({ state: "hidden" });
    evidence.push({ process, material, quantity: count, unitUsd, lowUsd, highUsd });
  }
  assert.notEqual(money(evidence[0].lowUsd), money(evidence[1].lowUsd));
  return evidence;
}

async function checkBreakdown({ page, base, metal, target, selected, frame, fits }) {
  const quantities = page.getByRole("region", { name: "Pick a process and quantity", exact: true })
    .getByRole("group", { name: "Quantity", exact: true });
  async function check(count) {
    const lot = count.toLocaleString("en-US");
    const section = page.getByRole("region", { name: "5-axis milling at " + lot, exact: true });
    await section.getByText(selected.material, { exact: true }).waitFor();
    const url = new URL(page.url());
    assert.equal(url.origin, base);
    assert.equal(url.pathname, target.pathname);
    assert.deepEqual([...url.searchParams], [...new URLSearchParams({ ...Object.fromEntries(target.searchParams), q: String(count) })]);
    assert.equal(await button(quantities, lot).getAttribute("aria-pressed"), "true");
    const rows = metal.stored.estimates.filter(e =>
      e.process === selected.process && e.material === selected.material && e.quantity === count);
    assert.equal(rows.length, 1);
    const [{ unit_cost_usd: price, confidence: band }] = rows;
    assert.equal(await section.locator(".big5 b").innerText(), money(price));
    assert((await section.locator(".big5").innerText()).includes(money(band.low_usd) + " to " + money(band.high_usd)));
    return { count, price };
  }
  const first = await check(quantity);
  await button(quantities, "100").click();
  const changed = await check(100);
  assert.notEqual(money(first.price), money(changed.price));
  const response = await page.reload({ waitUntil: "networkidle" });
  assert.equal(response.status(), 200);
  assert.deepEqual(await check(100), changed);
  await fits();
  await frame("finished-breakdown-reopened-1440");
  const tabs = page.getByRole("navigation", { name: "Cost breakdown", exact: true });
  const openTab = async (name, tab, count = quantity, proc = selected.process) => {
    const link = tabs.getByRole("link", { name, exact: true });
    const url = new URL(await link.getAttribute("href"), base);
    assert.equal(url.pathname, target.pathname);
    assert.deepEqual(Object.fromEntries(url.searchParams), { ...Object.fromEntries(target.searchParams), tab, q: String(count), proc });
    await link.click();
    await page.waitForURL(url.href);
  };

  const cell = page.getByRole("complementary", { name: "This cell, line by line" });
  const copy = page.getByRole("complementary", { name: "Decision summary", exact: true });
  await openTab("History", "history", 100);
  const firstURL = page.url();
  const savedText = await copy.locator(".sum").textContent();
  assert(savedText.includes("5-axis milling") && savedText.includes(selected.material));
  assert(savedText.includes("quantity 100 · " + money(changed.price)));
  await openTab("Compare", "compare", 100);
  await cell.getByRole("heading", { name: "5-axis milling at 100", exact: true }).waitFor();
  assert.equal(await cell.locator(".fig").first().locator("b").innerText(), money(changed.price));
  assert.equal(await button(page, "Open 5-axis milling at 100 in the sheet").getAttribute("aria-pressed"), "true");
  await fits();
  await frame("finished-compare-middle-1440");

  // A new selection must also change the text a buyer can take into a review.
  const other = metal.stored.estimates.filter(e =>
    e.process === "cnc_3axis" && e.material === selected.material && e.quantity === quantity);
  assert.equal(other.length, 1);
  const switched = other[0];
  await button(page, "Open 3-axis milling at 10,000 in the sheet").click();
  await cell.getByRole("heading", { name: "3-axis milling at 10,000", exact: true }).waitFor();
  const nextURL = page.url();
  await page.goBack();
  await page.waitForURL(firstURL);
  await copy.waitFor();
  assert.equal(await copy.locator(".sum").textContent(), savedText);
  // Read back only this generated part's text in the disposable CI browser.
  await page.bringToFront();
  await page.context().grantPermissions(["clipboard-write", "clipboard-read"], { origin: base });
  try {
    await button(copy, "Copy decision summary").click();
    await copy.getByText("Summary copied.", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), savedText);
    await frame("finished-back-copy-1440");
  } finally {
    await page.context().clearPermissions();
  }
  await page.goForward();
  await page.waitForURL(nextURL);
  await cell.getByRole("heading", { name: "3-axis milling at 10,000", exact: true }).waitFor();
  assert.equal(await cell.locator(".fig").first().locator("b").innerText(), money(switched.unit_cost_usd));
  await openTab("History", "history", quantity, switched.process);
  const changedText = await copy.locator(".sum").innerText();
  assert(changedText.includes("3-axis milling") && changedText.includes(switched.material));
  assert(changedText.includes("10,000") && changedText.includes(money(switched.unit_cost_usd)));
  assert(!changedText.includes("5-axis milling"));
  await frame("finished-compare-history-1440");
  await openTab("Compare", "compare", quantity, switched.process);
  await button(page, "Open 5-axis milling at 10,000 in the sheet").click();
  await cell.getByRole("heading", { name: "5-axis milling at 10,000", exact: true }).waitFor();
  await openTab("Line by line", "lines");
  assert.deepEqual(await check(quantity), first);

  await openTab("Summary", "summary");
  const summary = page.getByRole("complementary", { name: "The decision" });
  await summary.getByRole("heading", { name: "5-axis milling", exact: true }).waitFor();
  const top = await summary.locator(".top").innerText();
  assert(top.includes(selected.material) && top.includes(money(first.price)));
  await fits();
  const model = page.getByRole("slider", { name: /Drag, or use the arrow keys, to turn it/ });
  await model.locator("canvas").waitFor();
  const turns = [];
  for (const key of ["Home", "ArrowRight", "Home", "ArrowLeft"]) {
    await model.press(key);
    turns.push(Number(await model.getAttribute("aria-valuenow")));
  }
  assert.deepEqual(turns, [0, 10, 0, 350]);
  await model.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await frame("finished-selected-summary-1440");
  const slider = page.getByRole("slider", { name: "Order quantity", exact: true });
  const atSize = async count => {
    await page.waitForURL(url => url.pathname === target.pathname && url.searchParams.get("q") === String(count));
    const params = new URL(page.url()).searchParams;
    assert.deepEqual(Object.fromEntries(params), { ...Object.fromEntries(target.searchParams), tab: "summary", q: String(count) });
    await summary.locator(".smeta").filter({ hasText: count.toLocaleString("en-US") + (count === 1 ? " part" : " parts") }).waitFor();
    assert.equal(await slider.getAttribute("aria-valuetext"), count.toLocaleString("en-US") + (count === 1 ? " part" : " parts"));
  };
  await slider.press("Home");
  await atSize(1);
  await slider.scrollIntoViewIfNeeded();
  const box = await slider.boundingBox();
  const middle = box.y + box.height / 2;
  await page.mouse.move(box.x + 8, middle);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, middle, { steps: 10 });
  await page.mouse.up();
  await page.waitForURL(url => Number(url.searchParams.get("q")) > 1);
  const dragged = Number(new URL(page.url()).searchParams.get("q"));
  assert(dragged >= 80 && dragged <= 120);
  await atSize(dragged);
  await page.reload({ waitUntil: "networkidle" });
  await atSize(dragged);
  await slider.press("End");
  await atSize(quantity);
  assert((await summary.locator(".top").innerText()).includes(money(first.price)));

  await openTab("Compare", "compare");
  await cell.getByRole("heading", { name: "5-axis milling at 10,000", exact: true }).waitFor();
  assert((await cell.innerText()).includes(money(first.price)));
  const edit = cell.getByRole("link", { name: "Edit line by line", exact: true });
  assert.equal(new URL(await edit.getAttribute("href"), base).href, target.href);
  await edit.click();
  assert.deepEqual(await check(quantity), first);
  await openTab("History", "history");
  const answer = await copy.locator(".sum").innerText();
  assert(answer.includes("5-axis milling") && answer.includes(selected.material));
  assert(answer.includes("10,000") && answer.includes(money(first.price)));
  await openTab("Line by line", "lines");
  assert.deepEqual(await check(quantity), first);

  // An older link names a method and an unpriced order size, without a grade.
  const missing = new URL(target);
  missing.searchParams.delete("material");
  assert(!metal.stored.estimates.some(e => e.quantity === 99));
  missing.searchParams.set("q", "99");
  const unavailable = await page.goto(missing.href, { waitUntil: "networkidle" });
  assert.equal(unavailable.status(), 200);
  await page.getByText("This price is unavailable", { exact: true }).waitFor();
  assert.equal(await page.locator(".big5").count(), 0);
  const recover = button(page, "Show available prices at 100");
  await recover.waitFor();
  await fits();
  await frame("finished-unpriced-order-1440");
  await recover.click();
  await page.locator(".big5 b").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("decision"), metal.id);
  assert.equal(new URL(page.url()).searchParams.get("q"), "100");
  return { process: selected.process, material: selected.material, initial: first, reopened: changed,
    switched: { from: changed.count, process: switched.process, price: switched.unit_cost_usd, to: quantity },
    turns, restoredCopy: changed, forwardPrice: switched.unit_cost_usd, slider: { first: 1, dragged, reloaded: dragged, last: quantity },
    tabs: ["history", "compare", "back", "forward", "history", "compare", "lines", "summary", "compare", "lines", "history", "lines"], unpriced: 99, recovery: 100 };
}

// This browser-only response exercises synthetic evidence without writing a quote
// or changing the engine output. Read back the original record after this check.
async function checkAsymmetricRange({ page, base, metal, target, selected, frame, fits }) {
  const url = new URL(target);
  url.searchParams.set("q", "100");
  url.searchParams.set("tab", "summary");
  const endpoint = base + "/api/proxy/cost-decisions/" + encodeURIComponent(metal.id);
  const rowFor = record => record.estimates.filter(e =>
    e.process === selected.process && e.material === selected.material && e.quantity === 100);
  const [stored] = rowFor(metal.stored);
  const unit = stored.unit_cost_usd;
  const low = money(unit - 1);
  const high = money(unit + 4);
  const bounds = low + "–" + high;
  let reads = 0;
  const fixture = async route => {
    assert.equal(route.request().method(), "GET");
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    const data = await response.json();
    assert.equal(data.id, metal.id);
    const matches = rowFor(data.result);
    assert.deepEqual(matches, [stored]);
    data.result.decision.tooling_process = "injection_molding";
    data.result.decision.tooling_dfm_ready = false;
    matches[0].confidence = {
      low_usd: unit - 1, high_usd: unit + 4, point_usd: unit,
      level: 0.8, method: "measured-residual", n_samples: 8, validated: false,
      half_width_pct: 400 / unit, basis: "Synthetic browser exercise", label: "Synthetic range",
    };
    reads++;
    await route.fulfill({ response, json: data });
  };
  await page.route(endpoint, fixture);
  try {
    await page.setViewportSize({ width: 320, height: 770 });
    await page.goto(url.href, { waitUntil: "networkidle" });
    const summary = page.getByRole("complementary", { name: "The decision" });
    const top = summary.locator(".top");
    await top.getByText("Based on synthetic data", { exact: true }).waitFor();
    assert((await top.innerText()).includes(bounds));
    assert.doesNotMatch(await top.innerText(), /±/);
    const viewer = page.getByRole("slider", { name: /Drag, or use the arrow keys, to turn it/ });
    await viewer.locator("canvas").waitFor();
    const modelWidths = [];
    for (const width of [320, 390, 1024]) {
      await page.setViewportSize({ width, height: 770 });
      await viewer.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
      const size = await viewer.evaluate(el => {
        const bounds = el.getBoundingClientRect();
        const parent = el.parentElement.getBoundingClientRect();
        return { width: bounds.width, left: bounds.left - parent.left, right: parent.right - bounds.right };
      });
      await frame("finished-preview-" + width);
      assert(size.width >= 260 && size.left >= -1 && size.right >= -1, "The saved model must fit its column");
      await fits();
      modelWidths.push({ viewport: width, model: Math.round(size.width) });
    }
    await page.setViewportSize({ width: 320, height: 770 });
    await summary.getByRole("button", { name: /^How sure is this/ }).click();
    const band = summary.getByRole("img", { name: "Range " + low + " to " + high + ", estimate " + money(unit), exact: true });
    await band.waitFor();
    const percent = await band.evaluate(el => {
      const bar = el.getBoundingClientRect();
      const mark = el.querySelector("i").getBoundingClientRect();
      return Math.round(100 * (mark.x + mark.width / 2 - bar.x) / bar.width);
    });
    assert.equal(percent, 20);
    await band.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await frame("finished-asymmetric-320");
    await fits();
    await page.setViewportSize({ width: 1440, height: 900 });
    const tabs = page.getByRole("navigation", { name: "Cost breakdown", exact: true });
    await tabs.getByRole("link", { name: "Compare", exact: true }).click();
    const sheet = page.getByRole("complementary", { name: "This cell, line by line" });
    await sheet.getByRole("heading", { name: "5-axis milling at 100", exact: true }).waitFor();
    const text = await sheet.locator(".top").innerText();
    assert(text.includes(bounds) && text.includes("Based on synthetic data"));
    assert.doesNotMatch(text, /±/);
    const pick = button(page, "Open 5-axis milling at 100 in the sheet");
    assert((await pick.innerText()).includes(bounds));
    assert.equal(await pick.getAttribute("aria-pressed"), "true");
    await frame("finished-asymmetric-1440");
    await fits();
    assert(reads > 0);

    await page.goto(url.href, { waitUntil: "networkidle" });
    const why = summary.getByRole("link", { name: "Why, on the part", exact: true });
    const destination = new URL(await why.getAttribute("href"), base);
    assert.equal(destination.origin + destination.pathname, base + "/app/part/" + metal.hash);
    assert.equal(destination.searchParams.get("record"), metal.id);
    assert(destination.searchParams.has("problem") || destination.searchParams.get("problems") === "all");
    await why.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await frame("finished-redesign-source-1440");
    await why.click();
    await page.waitForURL(next => next.pathname === destination.pathname);
    await page.getByRole("navigation", { name: "Questions about this part" }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("record"), metal.id);
    await frame("finished-redesign-result-1440");
    return { source: "synthetic fixture", low, high, unit: money(unit), percent, endpointsMatched: true, modelWidths, redesignRecordMatched: true };
  } finally {
    await page.unroute(endpoint, fixture);
    await page.setViewportSize({ width: 1440, height: 900 });
  }
}

// Inspect a partial cost breakdown on a disposable response. No change reaches the record.
export function gapResponse(detail, price) {
  const data = structuredClone(detail);
  const { process, material, quantity } = price;
  const rows = data.result.estimates.filter(e =>
    e.process === process && e.material === material && e.quantity === quantity);
  assert.deepEqual(rows, [price]);
  const keys = Object.keys(price.line_items);
  assert(keys.length > 0 && price.unit_cost_usd > 1);
  rows[0].line_items = Object.fromEntries(keys.map((k, i) => [k, i === 0 ? 0.004 : 0]));
  data.user_disposition = "outside";
  data.disposition_basis = { process, material, quantity };
  return data;
}

async function checkInputGap({ page, base, metal, frame, fits, visit }) {
  const endpoint = base + "/api/proxy/cost-decisions/" + encodeURIComponent(metal.id);
  const [price] = metal.stored.estimates.filter(e => e.process === "cnc_3axis" && e.quantity === quantity);
  const amount = money(price.unit_cost_usd);
  const query = new URLSearchParams({ record: metal.id, lens: "cost", qty: String(quantity),
    proc: price.process, material: price.material });
  const screens = [
    ["part", "/app/part/" + metal.hash + "?" + query, "The answer"],
    ["record", "/app/parts/records/" + encodeURIComponent(metal.id), "The selected record"],
  ];
  let reads = 0;
  const fixture = async route => {
    assert.equal(route.request().method(), "GET");
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    const detail = await response.json();
    assert.equal(detail.id, metal.id);
    reads++;
    await route.fulfill({ response, json: gapResponse(detail, price) });
  };
  await page.route(endpoint, fixture);
  try {
    const views = [];
    for (const [screen, path, name] of screens) {
      const before = reads;
      await visit(path);
      const sheet = page.getByRole("complementary", { name, exact: true });
      const warning = sheet.getByRole("status").filter({ hasText: "The source lines add to $0.0040." });
      await warning.waitFor();
      assert(reads > before);
      const value = screen === "part"
        ? sheet.locator(".rank").getByRole("button", { name: /^3-axis milling/, pressed: true }).locator(".c.num")
        : sheet.locator(".lines .tot b");
      assert.equal(await value.innerText(), amount);
      assert.doesNotMatch(await sheet.locator(".lines").innerText(), /Rounding/);
      for (const width of [320, 1440]) {
        await page.setViewportSize({ width, height: width === 320 ? 770 : 900 });
        await warning.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
        await frame("finished-gap-" + screen + "-" + width);
        const text = await warning.innerText();
        assert.match(text, /Check the difference/);
        const stated = Number(text.split("from $").at(-1).replaceAll(",", "").replace(/\.$/, ""));
        assert.equal(stated, price.unit_cost_usd);
        assert(await warning.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        await fits();
        views.push({ screen, width, amount, text });
      }
    }
    return views;
  } finally {
    await page.unroute(endpoint, fixture);
    await page.setViewportSize({ width: 1440, height: 900 });
  }
}

export function assertSavedShop({ amount, row, subtitle, detail }, { unit, material, own }) {
  const expected = unit == null ? "Not priced" : money(unit);
  assert.equal(amount, expected);
  assert.equal(row, expected);
  assert(subtitle.includes(material + " · outside"));
  assert.match(detail, /your choice, outside/i);
  const evidence = subtitle + " " + detail;
  assert(!evidence.includes(money(own)));
  assert.doesNotMatch(evidence, /Could be|Fixture mill|machine time|2–3 days/i);
  if (unit == null) assert.doesNotMatch(evidence, /\d+ days|job shop/i);
  else {
    assert(subtitle.endsWith("7–10 days"));
    assert(detail.includes("Job shop · 7–10 days at 100"));
  }
}

export function assertReviewedShop({ reason, headline, by, row, source }, { own, unit }) {
  assert(own > unit);
  assert.match(reason, /Review the saved pick/);
  assert(reason.includes(money(own) + " each") && reason.includes(money(unit) + " each"));
  assert.doesNotMatch(reason, /less|cheaper|within/);
  assert.equal(headline, money(unit));
  assert.equal(row, money(unit));
  assert.equal(source, "Job shop · no range");
  assert.equal(by, "cheapest that works at 100, 3-axis milling at a job shop · 7–10 days" +
    " · ScaleCAD’s pick: 3-axis milling, " + money(own) + " · 2–3 days");
}

// The saved part has no declared machine. Exercise a job shop using the same
// operation on a read-only response, with no supplier or disposition write.
async function checkJobShop({ page, base, metal, plastic, sizes, frame, fits, visit }) {
  const path = "/app/part/" + metal.hash + "?" + new URLSearchParams({ record: metal.id, lens: "decide", qty: "100" });
  const endpoint = base + "/api/proxy/cost-decisions/" + encodeURIComponent(metal.id);
  const rows = metal.stored.estimates.filter(e => e.process === "cnc_3axis" && e.quantity === 100);
  assert.equal(rows.length, 1);
  const [row] = rows;
  const { process, material, unit_cost_usd: own } = row;
  const unit = 19.73;
  const savedRate = 19.7301;
  let state = "decide";
  const watch = request => {
    if (request.method() !== "GET" && request.url().startsWith(endpoint)) writes++;
  };
  let reads = 0;
  let writes = 0;
  const fixture = async route => {
    assert.equal(route.request().method(), "GET");
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    const data = await response.json();
    assert.equal(data.id, metal.id);
    const decision = data.result.decision;
    assert.deepEqual(decision, metal.stored.decision);
    const basis = "outside_cheaper";
    const delivery = { lead_low_days: 7, lead_high_days: 10 };
    const shop = { process, material, unit_cost_usd: state === "decide" ? unit : savedRate, ...delivery };
    const machine = { process, material, unit_cost_usd: own, machine: "Fixture mill",
      low_usd: row.confidence.low_usd, high_usd: row.confidence.high_usd, lead_low_days: 2, lead_high_days: 3 };
    decision.recommendation["100"] = { ...shop, dfm_ready: true, dfm_verdict: "pass",
      same_process_outside: true, in_house: false, basis };
    decision.options = { ...decision.options, 100: { in_house: machine, outside: {
      ...shop, same_process: true, low_usd: 14.21, high_usd: 23.84 }, pick: "outside", basis } };
    if (state === "adjusted") {
      decision.recommendation["100"] = { ...machine, dfm_ready: true, dfm_verdict: "pass",
        in_house: true, basis: "in_house_cheapest" };
      decision.options["100"] = { ...decision.options["100"], pick: "in_house", basis: "in_house_cheapest" };
    } else if (state !== "decide") {
      data.user_disposition = "outside";
      data.disposition_basis = { process, material, quantity: 100 };
      if (state === "withdrawn") {
        decision.recommendation["100"] = { ...machine, dfm_ready: true, dfm_verdict: "pass",
          in_house: true, basis: "in_house_only" };
        decision.options["100"] = { in_house: machine, outside: null, pick: "in_house", basis: "in_house_only" };
      }
    }
    reads++;
    await route.fulfill({ response, json: data });
  };
  page.on("request", watch);
  await page.route(endpoint, fixture);
  try {
    await visit(path);
    const sheet = page.getByRole("complementary", { name: "The answer" });
    const job = sheet.getByRole("radio", { name: /Make outside.*at a job shop/i });
    const top = sheet.locator(".top:visible");
    const widths = [320, 1440];
    for (const width of widths) {
      await page.setViewportSize({ width, height: width === 320 ? 770 : 900 });
      await job.waitFor();
      await frame("finished-job-choice-" + width);
      assert.equal(await job.getAttribute("aria-checked"), "true");
      assert.equal(await job.locator(".c.num").innerText(), money(unit));
      const shown = await top.innerText();
      assert(shown.includes(money(unit)) && shown.includes("7–10 days") && shown.includes(material));
      for (const price of [own, row.confidence.low_usd, row.confidence.high_usd]) assert(!shown.includes(money(price)));
      assert.doesNotMatch(await job.innerText(), /machine time|2–3 days|hours|kg/);
      assert.equal(await sheet.getByRole("button", { name: /^How sure is this/ }).count(), 0);
      await top.scrollIntoViewIfNeeded();
      await frame("finished-job-shop-" + width);
      await fits();
      await sheet.getByRole("radio", { name: /^Keep buying from our supplier/ }).click();
      assert.equal(await job.getAttribute("aria-checked"), "false");
      await job.click();
      assert.equal(await job.getAttribute("aria-checked"), "true");
      assert((await top.innerText()).includes(money(unit)));
    }
    assert(reads > 0);
    const saved = [];
    for (const condition of ["saved", "withdrawn"]) {
      state = condition;
      const previous = reads;
      await visit(path.replace("lens=decide", "lens=make"));
      const choice = top.locator(".fig").filter({ hasText: /your choice at 100/i });
      const method = sheet.getByRole("button", { name: /^3-axis milling.*your choice/i });
      await choice.waitFor();
      assert(reads > previous);
      if (await method.getAttribute("aria-pressed") !== "true") await method.click();
      const details = sheet.locator(".det").filter({ hasText: /your choice, outside/i });
      await details.waitFor();
      for (const width of widths) {
        await page.setViewportSize({ width, height: width === 320 ? 770 : 900 });
        await choice.scrollIntoViewIfNeeded();
        await frame("finished-job-" + condition + "-" + width);
        await method.scrollIntoViewIfNeeded();
        await frame("finished-job-" + condition + "-row-" + width);
        const shown = {
          amount: await choice.locator("b.num").innerText(),
          subtitle: await choice.locator("small").innerText(),
          row: await method.locator(".c.num").innerText(),
          detail: await details.innerText(),
        };
        assertSavedShop(shown, { unit: condition === "saved" ? savedRate : null, material, own });
        await fits();
        saved.push({ condition, width, ...shown });
      }
    }
    state = "adjusted";
    const reviewed = [];
    const before = reads;
    await visit(path);
    const warning = sheet.locator("p").filter({ hasText: "Review the saved pick" });
    await warning.waitFor();
    assert(reads > before);
    for (const width of widths) {
      await page.setViewportSize({ width, height: width === 320 ? 770 : 900 });
      await warning.scrollIntoViewIfNeeded();
      await frame("finished-job-review-" + width);
      await fits();
      reviewed.push({ width, reason: await warning.innerText() });
    }
    const opened = reads;
    await visit("/app/parts/compare?" + new URLSearchParams({ a: metal.id, b: plastic.id }));
    await button(sizes, "100").click();
    await page.getByRole("heading", { name: "Each process at 100", exact: true }).waitFor();
    assert(reads > opened);
    assert.equal(await page.getByLabel("Record A", { exact: true }).inputValue(), metal.id);
    const first = page.locator(".pair .side").first();
    const table = page.getByRole("region", { name: "Cost of each process for A and B" });
    const cell = table.locator(".tr").filter({ hasText: "3-axis milling" }).locator(":scope > span").nth(1);
    for (const view of reviewed) {
      await page.setViewportSize({ width: view.width, height: view.width === 320 ? 770 : 900 });
      await first.scrollIntoViewIfNeeded();
      await frame("finished-job-compare-" + view.width);
      await cell.scrollIntoViewIfNeeded();
      await frame("finished-job-table-" + view.width);
      await fits();
      view.headline = await first.locator(".price").innerText();
      view.by = await first.locator(".by").innerText();
      view.row = await cell.locator("b").innerText();
      view.source = await cell.locator("small").innerText();
      assertReviewedShop(view, { own, unit: savedRate });
    }
    assert.equal(writes, 0);
    return { fixture: true, own, unit, days: [7, 10], widths, writes, saved, reviewed };
  } finally {
    page.off("request", watch);
    await page.unroute(endpoint, fixture);
    await page.setViewportSize({ width: 1440, height: 900 });
  }
}

export function assertSearchTarget(href, base, metal, estimate, view) {
  const url = new URL(href);
  const lines = view === "lines";
  assert.equal(url.origin + url.pathname, base + "/app/part/" + metal.hash + (lines ? "/cost" : ""));
  const expected = {
    [lines ? "tab" : "lens"]: view,
    [lines ? "decision" : "record"]: metal.id,
    [lines ? "q" : "qty"]: String(estimate.quantity),
    proc: estimate.process,
    material: estimate.material,
  };
  assert.deepEqual([...url.searchParams].sort(), Object.entries(expected).sort());
}

async function checkPriceSearch({ page, base, metal, sheet, sizes, frame, fits, visit, proof }) {
  const [estimate] = metal.stored.estimates.filter(e => e.process === "cnc_3axis" && e.quantity === quantity);
  const amount = money(estimate.unit_cost_usd);
  const dialog = page.getByRole("dialog", { name: "Search and commands" });
  const nav = page.getByRole("navigation", { name: "Questions about this part" });
  const start = "/app/part/" + metal.hash + "?" + new URLSearchParams({ record: metal.id, lens: "cost", qty: "100" });
  for (const width of [1440, 320]) {
    proof.current = "Search the earlier estimate for 10,000 from a different quantity and process at " + width;
    await page.setViewportSize({ width, height: width === 320 ? 770 : 900 });
    await visit(start);
    await sheet.getByText("At 100, cheapest first", { exact: true }).waitFor();
    const rank = sheet.locator(".rank");
    const other = rank.getByRole("button", { name: /^5-axis milling/ });
    await other.click();
    assert.equal(await other.getAttribute("aria-pressed"), "true");

    async function search(label, query = label) {
      await page.mouse.move(1, 1);
      await page.keyboard.press("Control+k");
      const input = dialog.getByRole("combobox");
      await input.fill(query);
      const choice = dialog.getByRole("option").filter({ has: page.getByText(label, { exact: true }) });
      await choice.waitFor();
      assert.equal(await choice.getAttribute("aria-selected"), "true");
      if (label === "Cheapest at 10,000") {
        await dialog.getByText("3-axis milling · CNC " + estimate.material + ": " + amount + " each", { exact: true }).waitFor();
        await fits();
        await frame("finished-search-" + width);
      }
      if (width === 320) await choice.tap();
      else await input.press("Enter");
      await dialog.waitFor({ state: "hidden" });
    }

    async function checkMill() {
      await sheet.getByText("At 10,000, cheapest first", { exact: true }).waitFor();
      assertSearchTarget(page.url(), base, metal, estimate, "cost");
      assert.equal(await button(sizes, "10,000").getAttribute("aria-pressed"), "true");
      const picked = rank.getByRole("button", { name: /^3-axis milling/, pressed: true });
      assert.equal(await picked.locator(".c.num").innerText(), amount);
      const link = sheet.getByRole("link", { name: "Open the cost breakdown", exact: true });
      assertSearchTarget(new URL(await link.getAttribute("href"), base), base, metal, estimate, "lines");
      await picked.scrollIntoViewIfNeeded();
      await fits();
    }

    await search("Cheapest at 10,000", width === 320 ? "cheapest at 10000" : "Cheapest at 10,000");
    await checkMill();
    await frame("finished-search-price-" + width);
    await search("Specs");
    const material = sheet.getByRole("radio", { name: /^Aluminum/, checked: true });
    await material.waitFor();
    assertSearchTarget(page.url(), base, metal, estimate, "use");
    assert.equal(await material.locator(".c.num").innerText(), "from " + amount);
    await material.scrollIntoViewIfNeeded();
    await fits();
    await frame("finished-search-specs-" + width);
    await nav.getByRole("button", { name: /^Cost/ }).click();
    await checkMill();
    await search("Cost breakdown");
    const section = page.getByRole("region", { name: "3-axis milling at 10,000", exact: true });
    await section.getByText(estimate.material, { exact: true }).waitFor();
    assertSearchTarget(page.url(), base, metal, estimate, "lines");
    assert.equal(await section.locator(".big5 b").innerText(), amount);
    await fits();
    await frame("finished-search-lines-" + width);
    proof.checks.push({ name: proof.current, quantity, unitUsd: estimate.unit_cost_usd, grade: estimate.material,
      input: width === 320 ? "touch" : "keyboard", sameRecord: true, samePriceOnSpecsAndLines: true });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function checkQuantityReturn({ page, base, metal, sheet, sizes, frame, fits, visit }) {
  const part = "/app/part/" + metal.hash;
  const endpoint = "/api/proxy/parts/" + metal.hash + "/recheck";
  await sheet.getByLabel("Other quantity").fill("25");
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === endpoint),
    sheet.getByRole("button", { name: /^Price 25\b/ }).click(),
  ]);
  assert(response.ok());
  const receipt = await response.json();
  await page.waitForURL(url => url.pathname === part && url.searchParams.get("qty") === "25" &&
    url.searchParams.has("record"), { timeout: 90_000 });
  let report = receipt;
  if (response.status() === 202) {
    const job = await page.context().request.get(base + "/api/proxy/checks/" + encodeURIComponent(receipt.check_id));
    assert.equal(job.status(), 200);
    report = (await job.json()).result;
  }
  const id = report.saved?.id;
  assert(id && id !== metal.id && report.recheck.source === "kept" && report.recheck.mesh_hash === metal.hash);
  const mill = report.estimates.find(e => e.quantity === 25 && e.process === "cnc_3axis");
  assert(mill?.unit_cost_usd > 0 && mill.route_complete !== false && !mill.missing_operations?.length);
  const price = money(mill.unit_cost_usd);
  async function checkPrice() {
    await sheet.getByText("At 25, cheapest first", { exact: true }).waitFor();
    const url = new URL(page.url());
    assert.equal(url.origin + url.pathname, base + part);
    assert.deepEqual(url.searchParams.getAll("record"), [id]);
    assert.equal(url.searchParams.get("lens"), "cost");
    assert.equal(url.searchParams.get("qty"), "25");
    assert.equal(await button(sizes, "25").getAttribute("aria-pressed"), "true");
    const selected = sheet.locator(".rank").getByRole("button", { name: /^3-axis milling/, pressed: true });
    assert.equal(await selected.locator(".c.num").innerText(), price);
    const link = sheet.getByRole("link", { name: "Open the cost breakdown", exact: true });
    const target = new URL(await link.getAttribute("href"), base);
    assert.equal(target.origin + target.pathname, base + part + "/cost");
    assert.deepEqual(target.searchParams.getAll("decision"), [id]);
    assert.equal(target.searchParams.get("proc"), mill.process);
    assert.equal(target.searchParams.get("material"), mill.material);
    assert.equal(target.searchParams.get("q"), "25");
  }
  await checkPrice();
  await frame("finished-repriced");
  await page.locator(".hud").getByRole("link", { name: /^History/ }).click();
  await page.waitForURL(url => url.pathname === part + "/history");
  await page.getByRole("complementary", { name: "Decision history" }).waitFor();
  await page.goBack();
  await checkPrice();
  await frame("finished-repriced-back");
  await page.reload();
  await checkPrice();
  await frame("finished-repriced-reload");

  await page.setViewportSize({ width: 320, height: 770 });
  const ambiguous = new URL(page.url());
  ambiguous.searchParams.append("record", metal.id);
  await visit(ambiguous.pathname + ambiguous.search);
  await page.getByRole("heading", { name: "Saved price unavailable" }).waitFor();
  assert.equal(await sheet.count(), 0);
  await fits();
  await frame("finished-ambiguous-320");
  await page.goBack();
  await checkPrice();
  await sheet.locator(".rank").scrollIntoViewIfNeeded();
  await fits();
  await frame("finished-repriced-320");
  await page.setViewportSize({ width: 1440, height: 900 });
  return { quantity: 25, unitUsd: mill.unit_cost_usd, material: mill.material, sameRecordAfterBackAndReload: true,
    ambiguousRecordRefused: true, restoredAtWidth: 320 };
}

export async function checkFinishedPrice({ page, base, proof, result, reprice, fits, frame }) {
  assert.equal(base, "http://localhost:3000");
  assert.equal(process.env.GITHUB_ACTIONS, "true");
  assert.equal(new URL(process.env.DATABASE_URL).hostname, "localhost");
  assert.equal(new URL(page.url()).origin, base);
  const visit = async path => {
    const response = await page.goto(base + path, { waitUntil: "networkidle", timeout: 45_000 });
    assert.equal(response.status(), 200);
    assert.equal(new URL(page.url()).origin, base);
    assert.equal(new URL(page.url()).pathname, new URL(path, base).pathname);
  };
  const sizes = page.getByRole("group", { name: "Quantity", exact: true });
  proof.current = "Reprice the same private slotted block in aluminum";
  const file = slottedBlock();
  await page.setViewportSize({ width: 1440, height: 900 });
  await visit("/app/check");
  const drop = page.getByRole("group", { name: "Drop a CAD file here" });
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), button(drop, "Choose a file").click()]);
  await picker.setFiles(file);
  const plastic = await result(file, () => button(page, "Check it").click());
  // Subtract the two overlapping cuts from a 60 × 60 × 30 mm block.
  assert(Math.abs(plastic.volume - (108000 - 3000 - 15400 + 1200)) < 0.01);
  assert.equal(plastic.material, "polymer");
  assert.equal(plastic.stored.material_class, "polymer");
  assert.equal(plastic.stored.assumptions.find(a => a.name === "material_class")?.provenance, "DEFAULT");
  const panel = page.getByRole("status", { name: "Checked", exact: true });
  const aluminum = panel.getByRole("radio", { name: "Aluminum", exact: true });
  assert.equal(await panel.getByRole("radio", { checked: true }).count(), 0);
  const metal = await reprice(file, () => aluminum.click());
  assert.equal(metal.stored.assumptions.find(a => a.name === "material_class")?.provenance, "USER");
  assert.notEqual(metal.id, plastic.id);
  assert.equal(metal.hash, plastic.hash);
  proof.prices = expectedPrices(metal);
  const price = money(proof.prices.millingUsd);
  const estimates = metal.stored.estimates.filter(row => row.quantity === quantity);
  const blank = estimates.find(row => row.process === "investment_casting");
  assert.equal(blank.route_complete, false);
  assert(blank.missing_operations.includes("finish_machining"));
  assert.equal(estimates.find(row => row.process === "cnc_3axis").route_complete, true);
  await panel.getByText("Record " + metal.id.slice(0, 8), { exact: false }).waitFor();
  await panel.getByText(/^(Priced in|Prices use) aluminum$/).waitFor();
  assert(await aluminum.isChecked());
  proof.checks.push({ name: proof.current, volumeMm3: plastic.volume, privateRecords: 2, matchedSha256: true });

  proof.current = "Cost ranks milling and omits unfinished blanks";
  await button(panel, "Open result").click();
  await panel.waitFor({ state: "hidden" });
  const nav = page.getByRole("navigation", { name: "Questions about this part" });
  await nav.getByRole("button", { name: /^Cost/ }).click();
  await button(sizes, "10,000").click();
  const sheet = page.getByRole("complementary", { name: "The answer" });
  await sheet.getByText("At 10,000, cheapest first", { exact: true }).waitFor();
  const rank = sheet.locator(".rank");
  const mill = rank.getByRole("button", { name: /^3-axis milling/ });
  assert.equal(await mill.locator(".c.num").innerText(), price);
  assert.doesNotMatch(await rank.innerText(), /Investment casting|Sand casting|Forging/);
  const summary = sheet.locator(".kv").filter({ hasText: "Cheapest at 10,000" });
  assert.match(await summary.locator(":scope > span").first().innerText(), /3-axis milling/);
  assert.equal(await summary.locator(":scope > b").first().innerText(), price);
  const note = sheet.getByText(/Blank prices exclude finish machining|routes? without a finished price/);
  await note.scrollIntoViewIfNeeded();
  await fits();
  await frame("finished-cost");
  const ranking = proof.current;
  proof.current = "History, Back and reload keep the price for 25 on the new record";
  const returned = await checkQuantityReturn({ page, base, metal, sheet, sizes, frame, fits, visit });
  proof.checks.push({ name: proof.current, ...returned });
  await checkPriceSearch({ page, base, metal, sheet, sizes, frame, fits, visit, proof });
  proof.current = ranking;
  await visit("/app/part/" + metal.hash + "?" + new URLSearchParams({ record: metal.id, lens: "cost", qty: String(quantity) }));
  await sheet.getByText("At 10,000, cheapest first", { exact: true }).waitFor();
  const evidence = await checkMillingEvidence({ sheet, metal, decision: false, frame, fits });
  const selected = evidence[1];
  const link = sheet.getByRole("link", { name: "Open the cost breakdown", exact: true });
  const target = new URL(await link.getAttribute("href"), base);
  assert.equal(target.origin + target.pathname, base + "/app/part/" + metal.hash + "/cost");
  assert.deepEqual(Object.fromEntries(target.searchParams), {
    tab: "lines", decision: metal.id, proc: selected.process, material: selected.material, q: String(quantity),
  });
  await link.click();
  const breakdown = await checkBreakdown({ page, base, metal, target, selected, frame, fits });
  const rangeProbe = await checkAsymmetricRange({ page, base, metal, target, selected, frame, fits });
  const jobShop = await checkJobShop({ page, base, metal, plastic, sizes, frame, fits, visit });
  proof.checks.push({ name: proof.current, evidence, breakdown, rangeProbe, jobShop });
  proof.current = "A partial set of inputs flags a difference on the part and the saved record";
  const inputGap = await checkInputGap({ page, base, metal, frame, fits, visit });
  proof.checks.push({ name: proof.current, inputGap });

  proof.current = "Open the saved aluminum and plastic records";
  await visit("/app/parts/compare?" + new URLSearchParams({ a: metal.id, b: plastic.id }));
  for (const width of [1440, 320]) {
    proof.current = "Compare withholds the unfinished price and delta at " + width;
    await page.setViewportSize({ width, height: width === 320 ? 770 : 900 });
    const select = label => width === 320 ? button(sizes, label).tap() : button(sizes, label).click();
    // Compare opens on the largest shared lot. Force a real change each time.
    await select("100");
    await page.getByRole("heading", { name: "Each process at 100", exact: true }).waitFor();
    await select("10,000");
    await page.getByRole("heading", { name: "Each process at 10,000", exact: true }).waitFor();
    assert.equal(await page.getByLabel("Record A", { exact: true }).inputValue(), metal.id);
    assert.equal(await page.getByLabel("Record B", { exact: true }).inputValue(), plastic.id);
    const first = page.locator(".pair .side").first();
    assert.equal(await first.locator(".price").innerText(), price);
    assert.match(await first.locator(".by").innerText(), /cheapest that works at 10,000, 3-axis milling/);
    const table = page.getByRole("region", { name: "Cost of each process for A and B" });
    const picked = table.locator(".tr.pick").filter({ hasText: "3-axis milling" });
    assert.equal(await picked.locator(":scope > span").nth(1).locator("b").innerText(), price);
    const data = table.getByRole("table");
    assert.equal(await data.getByRole("columnheader").count(), 4);
    assert(await data.getByRole("row").evaluateAll((rows, size) => rows.slice(1).every(row => {
      const [heading, a, b, delta] = [...row.children];
      const rect = el => el.getBoundingClientRect();
      const cells = [a, b, delta];
      const room = [heading, ...cells].every(el => el.scrollWidth <= el.clientWidth + 1);
      if (!room || rect(a).right + 5 > rect(b).left || rect(b).right + 5 > rect(delta).left) return false;
      if (size > 500) return rect(heading).right + 5 <= rect(a).left;
      return rect(heading).bottom + 4 <= rect(a).top &&
        cells.every((el, i) => getComputedStyle(el, "::before").content.includes(["A", "B", "B vs A"][i]));
    }), width), "Price text must stay clear of process names and adjacent amounts");
    const casting = table.locator(".tr").filter({ hasText: "Investment casting" });
    const cell = casting.locator(":scope > span").nth(1);
    assert.equal(await cell.locator("b").innerText(), "No finished price");
    assert(!(await cell.innerText()).includes("$"));
    assert.equal(await casting.locator(".d").innerText(), "—");
    await cell.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await fits();
    assert(await cell.evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
      el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth));
    await frame("finished-compare-" + width);
    proof.checks.push({ name: proof.current });
  }

  proof.current = "Cost breakdown opens the saved mill price without a casting offer";
  await page.setViewportSize({ width: 1440, height: 900 });
  await visit("/app/part/" + metal.hash + "/cost?" + new URLSearchParams({ decision: metal.id, tab: "compare" }));
  const open = button(page, "Open 3-axis milling at 10,000 in the sheet");
  await open.click();
  const detail = page.getByRole("complementary", { name: "This cell, line by line" });
  await detail.getByRole("heading", { name: "3-axis milling at 10,000", exact: true }).waitFor();
  assert.equal(await open.locator("b").innerText(), price);
  assert.equal(await detail.locator(".fig").first().locator("b").innerText(), price);
  assert.doesNotMatch(await page.locator("table.ct").innerText(), /Investment casting|Sand casting|Forging/);
  await fits();
  await frame("finished-breakdown");
  proof.checks.push({ name: proof.current });
  await checkHandoff({ page, base, metal, proof, frame });
  await checkTypedPrice({ page, base, metal, proof, frame, fits, visit });
  await checkBuyerReplies({ page, base, proof, frame, fits });
  return metal;
}

async function checkTypedPrice({ page, base, metal, proof, frame, fits, visit }) {
  proof.current = "Reject ambiguous supplier amounts before saving anything";
  const path = "/app/part/" + metal.hash + "?" + new URLSearchParams({ record: metal.id, lens: "decide" });
  const context = base + "/api/proxy/part-context/" + metal.hash;
  const isSave = request => request.method() === "PUT" && request.url() === context;
  let writes = 0;
  const count = request => { if (isSave(request)) writes++; };
  const shown = page.getByText("$12.40 per 2 ($6.20 each) · you entered it", { exact: true });
  await page.setViewportSize({ width: 320, height: 765 });
  await visit(path);
  await button(page, "Add a price").click();
  const form = page.locator(".bp-form");
  const price = form.getByLabel("Price, US dollars", { exact: true });
  const per = form.getByLabel("Per", { exact: true });
  const save = button(form, "Save");
  page.on("request", count);
  try {
    for (const [amount, countText, warning] of [
      ["12,40", "2", /Use up to four decimal places/],
      ["12.40", "1,5", /how many parts/],
      ["0.0001", "10000000", /0\.000001 per part/],
    ]) {
      await price.fill(amount);
      await per.fill(countText);
      await save.click();
      const error = form.getByRole("alert").filter({ hasText: warning });
      await error.waitFor();
      assert.equal(writes, 0);
      await fits();
      if (amount === "12,40") {
        await error.evaluate(el => el.scrollIntoView({ block: "center" }));
        await frame("finished-price-warning-320");
      }
    }
    proof.checks.push({ name: proof.current, refused: 3, writes });
    proof.current = "Save a price per two in the active workspace";
    await price.fill("12.40");
    await per.fill("2");
    const [saved] = await Promise.all([page.waitForResponse(r => isSave(r.request())), save.click()]);
    assert.equal(saved.status(), 200);
    const request = saved.request();
    for (const header of ["x-scalecad-account-id", "x-scalecad-workspace-id"]) assert(request.headers()[header]);
    assert.deepEqual(request.postDataJSON(), { buy_price: { price_usd: 12.4, per: 2 } });
    const declared = await saved.json();
    assert.equal(declared.buy_price.usd_each, 6.2);
    assert.equal(declared.buy_price.price_usd, 12.4);
    assert.equal(declared.buy_price.per, 2);
    assert.equal(declared.buy_price.source, "you");
    assert.equal(declared.decisions_marked_stale ?? 0, 0);
    await shown.waitFor();
    await shown.evaluate(el => el.scrollIntoView({ block: "center" }));
    await fits();
    await frame("finished-price-saved-320");
    await page.getByText("Current price saved on the part. The record is unchanged.", { exact: true }).waitFor({ state: "hidden" });
    const sheet = page.getByRole("complementary", { name: "The answer" });
    const evidence = await checkMillingEvidence({ sheet, metal, decision: true, frame, fits });
    const supplier = sheet.getByRole("radio", { name: /^Keep buying from our supplier/ });
    await supplier.click();
    assert.equal(await supplier.getAttribute("aria-checked"), "true");
    assert.equal(await supplier.locator(".c.num").innerText(), "$6.20");
    assert.equal(await sheet.getByRole("button", { name: /^How sure is this/ }).count(), 0);
    const top = sheet.locator(".top:visible");
    assert.equal(await top.locator(".fig b").innerText(), "$6.20");
    assert((await top.innerText()).includes("You entered it"));
    assert.doesNotMatch(await top.innerText(), /Assumed range|Based on (?:\d+ real cost records|synthetic data)|±/);
    await top.scrollIntoViewIfNeeded();
    await fits();
    await frame("finished-supplier-price-320");
    assert.equal(writes, 1);
    proof.checks.push({ name: proof.current, writes, eachUsd: 6.2, per: 2, evidence, supplierRange: false });
  } finally {
    page.off("request", count);
  }

  proof.current = "Reopen the saved price per two parts";
  await page.setViewportSize({ width: 1440, height: 900 });
  await visit(path);
  await shown.waitFor();
  await shown.evaluate(el => el.scrollIntoView({ block: "center" }));
  await fits();
  await frame("finished-price-saved-1440");
  proof.checks.push({ name: proof.current, per: 2, priceUsd: 12.4, reopened: true });

  proof.current = "Keep the entered lot through cancel, correction and reload";
  const change = button(page.locator(".bp-head"), "Change");
  const openAmount = async (amount, count) => {
    await change.click();
    assert.equal(await price.inputValue(), String(amount));
    assert.equal(await per.inputValue(), String(count));
    assert.equal(await form.getByRole("alert").count(), 0);
  };
  let savedAmount = 12.4;
  let savedCount = 2;
  const corrections = [];
  writes = 0;
  page.on("request", count);
  try {
    await openAmount(savedAmount, savedCount);
    await price.fill("18,50");
    await per.fill("10");
    await save.click();
    await form.getByRole("alert").waitFor();
    await button(form, "Cancel").click();
    await openAmount(savedAmount, savedCount);
    await price.fill("12.40");
    await save.click();
    await form.waitFor({ state: "hidden" });
    assert.equal(writes, 0);
    for (const [width, amount, parts, each, label] of [
      [1440, 1.005, 7, 0.14357142857142857, "$1.005 per 7 (about $0.143571 each)"],
      [320, 0.004, 1, 0.004, "$0.004 each"],
      // Restore the real lot through the editor before the machine and approval checks.
      [1280, 12.4, 2, 6.2, "$12.40 per 2 ($6.20 each)"],
    ]) {
      await page.setViewportSize({ width, height: width === 320 ? 765 : 900 });
      await openAmount(savedAmount, savedCount);
      await price.fill(String(amount));
      await per.fill(String(parts));
      const [updated] = await Promise.all([page.waitForResponse(r => isSave(r.request())), save.click()]);
      assert.equal(updated.status(), 200);
      assert.deepEqual(updated.request().postDataJSON(), { buy_price: { price_usd: amount, per: parts } });
      const receipt = await updated.json();
      assert.equal(receipt.buy_price.usd_each, each);
      assert.equal(receipt.buy_price.price_usd, amount);
      assert.equal(receipt.buy_price.per, parts);
      assert.equal(receipt.buy_price.source, "you");
      assert.equal(receipt.decisions_marked_stale ?? 0, 0);
      const current = page.locator(".bp-head").getByText(label + " · you entered it", { exact: true });
      await current.waitFor();
      const response = await page.reload({ waitUntil: "domcontentloaded" });
      assert.equal(response.status(), 200);
      await current.waitFor();
      await current.evaluate(el => el.scrollIntoView({ block: "center" }));
      await fits();
      await frame("finished-corrected-price-" + width);
      await openAmount(amount, parts);
      await button(form, "Cancel").click();
      savedAmount = amount;
      savedCount = parts;
      corrections.push({ width, priceUsd: amount, per: parts, eachUsd: each, reopened: true });
      assert.equal(writes, corrections.length);
    }
    proof.checks.push({ name: proof.current, corrections, writes, unchangedWrites: 0 });
  } finally {
    page.off("request", count);
    await page.setViewportSize({ width: 1440, height: 900 });
  }

  proof.current = "Verify that price edits kept the recorded estimates and decision unchanged";
  const record = await readSavedDecision(page.context().request, base, metal.id);
  assert.deepEqual(record.result.estimates, metal.stored.estimates);
  assert.deepEqual(record.result.decision, metal.stored.decision);
  proof.checks.push({ name: proof.current, unchangedEstimates: true });
}

// Compare against the original persisted result. CSV repeats a process per cost line.
export function assertTransfer(rows, prices) {
  const mill = rows.filter(row => row.process === "cnc_3axis" && Number(row.quantity) === prices.quantity);
  assert(mill.length > 0);
  for (const row of mill) assert.equal(Number(row.unit_cost_usd), prices.millingUsd);
  assert(!rows.some(row => row.process === "investment_casting" && row.unit_cost_usd != null));
}

export function checkUnitColumn(rows, prices) {
  assertTransfer(rows, prices);
  const lines = rows.filter(row => row.process === "cnc_3axis" && Number(row.quantity) === prices.quantity);
  const places = value => {
    const [, sign, whole, digits = ""] = /^(-?)(\d+)(?:\.(\d{1,4}))?$/.exec(String(value)) ?? [];
    assert(whole, "Expected a numeric amount at engine precision");
    return BigInt(sign + whole + digits.padEnd(4, "0"));
  };
  let total = 0n;
  for (const row of lines) {
    assert(row.line && row.line !== "Not in the lines");
    total += places(row.line_usd);
  }
  assert.equal(total, places(prices.millingUsd));
  return lines.length;
}

async function checkHandoff({ page, base, metal, proof, frame }) {
  const { disposable } = await import("./workspace-privacy.mjs");
  assert(disposable(process.env));
  const owner = page.context().request;
  const record = base + "/api/proxy/cost-decisions/" + encodeURIComponent(metal.id);
  const direct = { maxRedirects: 0 };
  const change = { ...direct, headers: { origin: base } };

  proof.current = "Private JSON retains exclusions and the cost CSV omits the unfinished blank";
  const raw = await owner.get(record + "/export.json", direct);
  assert.equal(raw.status(), 200);
  assert.deepEqual((await raw.json()).estimates, metal.estimates);
  const csv = await owner.get(record + "/export.csv", direct);
  assert.equal(csv.status(), 200);
  const rows = JSON.parse(execFileSync("python3", ["-ISB", "-c",
    "import csv, json, sys; json.dump(list(csv.DictReader(sys.stdin)), sys.stdout)"], {
    input: await csv.body(), stdio: ["pipe", "pipe", "pipe"], timeout: 5_000, maxBuffer: 4_194_304,
  }));
  const reconciled = checkUnitColumn(rows, proof.prices);
  proof.checks.push({ name: proof.current, costLines: rows.length, reconciled });

  const browser = page.context().browser();
  for (const n of [quantity, 17]) {
    proof.current = "Open a cost-only link at " + n + " outside the buyer's account";
    const supplier = await browser.newContext({ viewport: { width: 320, height: 740 }, hasTouch: true });
    try {
      await supplier.route("**/*", route =>
        new URL(route.request().url()).origin === base ? route.continue() : route.abort());
      const issued = await owner.post(record + "/share", {
        ...change, data: { include_cost: true, include_cad: false, quantity: n, expires_in_days: 1 },
      });
      assert.equal(issued.status(), 200);
      let publicUrl;
      try {
        const { share_short_id: id } = await issued.json();
        assert(/^[a-zA-Z0-9]{12}$/.test(id));
        const path = "/s/cost/" + id;
        publicUrl = base + "/api/public-share" + path;
        const copy = await supplier.request.get(publicUrl, direct);
        assert.equal(copy.status(), 200);
        const body = await copy.json();
        assert.equal(body.quantity, n);
        assert.equal(body.includes_cost_estimate, true);
        assert.equal(body.cad, null);
        assertTransfer(body.cost.estimates, proof.prices);
        assert.equal((await supplier.request.get(publicUrl + "/cad", direct)).status(), 404);
        const guest = await supplier.newPage();
        guest.setDefaultTimeout(12_000);
        const errors = [];
        guest.on("pageerror", err => errors.push(err.name));
        const response = await guest.goto(base + path, { waitUntil: "networkidle", timeout: 30_000 });
        assert.equal(response.status(), 200);
        assert(guest.url() === base + path);
        const ways = guest.getByRole("list", { name: "The buyer's cost estimate", exact: true });
        const target = n === quantity
          ? ways.getByRole("listitem").filter({ hasText: /3-axis milling/i })
          : guest.getByText("No finished part price is available at this quantity.", { exact: true });
        await target.scrollIntoViewIfNeeded();
        if (n === quantity) {
          assert.equal(await target.locator("b").innerText(), money(proof.prices.millingUsd));
          const ranked = ways.getByRole("listitem");
          assert.match(await ranked.first().innerText(), /3-axis milling/i);
          const change = ranked.filter({ hasText: /die casting/i });
          assert.match(await change.innerText(), /only after a design change/i);
          assert(await change.evaluate(item => item.classList.contains("h-redesign")));
          assert.doesNotMatch(await ways.innerText(), /Investment casting|Sand casting|Forging/i);
        } else {
          assert.equal(await ways.count(), 0);
        }
        assert.equal(await guest.locator("a[download]").count(), 0);
        assert.deepEqual(errors, []);
        assert(await target.evaluate(el => el.getBoundingClientRect().left >= 0 &&
          el.getBoundingClientRect().right <= innerWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1));
        await frame("finished-supplier-" + n, guest);
        if (n === 17) {
          await submitReply(guest, body, frame);
          assert.deepEqual(errors, []);
        }
      } finally {
        const revoked = await owner.delete(record + "/share", change);
        assert.equal(revoked.status(), 200);
      }
      assert.equal((await supplier.request.get(publicUrl, direct)).status(), 410);
      proof.checks.push({ name: proof.current, priceShown: n === quantity, cadStatus: 404, revokedStatus: 410 });
    } finally {
      await supplier.close();
    }
  }
}
