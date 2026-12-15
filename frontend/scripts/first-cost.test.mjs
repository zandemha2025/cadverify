import assert from "node:assert/strict";
import { test } from "node:test";
import { readSavedDecision, assertReviewedShop, assertSavedShop, gapResponse, assertSearchTarget, assertTransfer, checkUnitColumn, expectedPrices, expectedUnit } from "./first-cost.mjs";

const savedId = "01J6ZWSAPKM847SJKV9CYJ2G5M";
const site = "http://localhost:3000";
const reply = (value, status = 200) => ({ status: () => status, json: async () => value });

test("the runner reopens the exact private record and never follows a redirect", async () => {
  const record = { id: savedId, is_public: false };
  const paths = [];
  const request = { get: async (url, options) => {
    paths.push([url, options]);
    return reply(record);
  } };
  assert.deepEqual(await readSavedDecision(request, site, savedId), record);
  await assert.rejects(readSavedDecision(request, site, "wrong-id"));
  assert.deepEqual(paths, [[site + "/api/proxy/cost-decisions/" + savedId, { maxRedirects: 0, maxRetries: 1 }]]);
});

test("the saved check fails on HTTP errors, mismatches, public records and unreadable results", async () => {
  const record = { id: savedId, is_public: false };
  for (const result of [
    ...[301, 401, 404, 429, 503].map(status => reply(record, status)),
    reply({ ...record, id: savedId.slice(0, -1) + "A" }),
    reply({ ...record, is_public: true }), reply({ id: savedId }),
    { status: () => 200, json: async () => { throw new SyntaxError(); } },
  ]) {
    let reads = 0;
    const request = { get: async () => { reads++; return result; } };
    await assert.rejects(readSavedDecision(request, site, savedId));
    assert.equal(reads, 1);
  }
});

test("a failed read reports only the connection category in the capture", async () => {
  for (const [message, name] of [
    ["apiRequestContext.get: read ECONNRESET", "SavedDecisionECONNRESET"],
    ["apiRequestContext.get: socket hang up", "SavedDecisionReset"],
    ["apiRequestContext.get: unexpected", "SavedDecisionTransportError"],
  ]) {
    const request = { get: async () => { throw new Error(message + "\nUnrelated details ECONNREFUSED"); } };
    await assert.rejects(readSavedDecision(request, site, savedId), error =>
      error.name === name && !error.message.includes("Unrelated"));
  }
});

const blank = { quantity: 10000, process: "investment_casting", unit_cost_usd: 1.75,
  finish_machining_excluded: { per_part_usd: 0.4, once_usd: 21 } };
const mill = { quantity: 10000, process: "cnc_3axis", unit_cost_usd: 12.12, dfm_ready: true };
const estimates = [mill, blank];
const storedBlank = { ...blank, route_complete: false, missing_operations: ["finish_machining"] };
const stored = { material_class: "aluminum", estimates: [mill, storedBlank] };
const prices = expectedPrices({ material: "aluminum", estimates, stored });

test("the checked quantity and mill price reach the handoff unchanged", () => {
  assertTransfer([mill], prices);
  assertTransfer([{ ...mill, quantity: "10000", unit_cost_usd: "12.12" }], prices);
});

test("a safe-looking header must not hide a cheaper unfinished price", () => {
  for (const wrong of [[mill, blank], [], [{ ...mill, quantity: 100 }], [{ ...mill, unit_cost_usd: 1.75 }],
    [mill, { ...mill, unit_cost_usd: 0.01 }], [mill, { ...blank, quantity: 100 }]]) {
    assert.throws(() => assertTransfer(wrong, prices));
  }
});

test("the regression needs a genuine cheaper blank and a saved, complete mill option", () => {
  for (const changed of [[{ ...mill, route_complete: false }, blank], [mill, { ...blank, unit_cost_usd: 22 }],
    [{ ...mill, unit_cost_usd: 11 }, blank], [mill]]) {
    assert.throws(() => expectedPrices({ material: "aluminum", estimates: changed, stored }));
  }
});

test("reopening must flag the omitted operation without changing the amount or rate evidence", () => {
  for (const saved of [blank, { ...storedBlank, route_complete: true }, { ...storedBlank, missing_operations: [] },
    { ...storedBlank, unit_cost_usd: 1.70 }, { ...storedBlank, finish_machining_excluded: null }]) {
    assert.throws(() => expectedPrices({ material: "aluminum", estimates, stored: { ...stored, estimates: [mill, saved] } }));
  }
});

test("finding a price requires the right record, grade, process and order size together", () => {
  const base = "http://localhost:3000";
  const part = { id: "ORIGINAL", hash: "block" };
  const price = { ...mill, material: "6061 + T6" };
  for (const view of ["cost", "use", "lines"]) {
    const breakdown = view === "lines";
    const path = base + "/app/part/block" + (breakdown ? "/cost" : "");
    const record = breakdown ? "decision" : "record";
    const qty = breakdown ? "q" : "qty";
    const params = new URLSearchParams({
      [record]: part.id, [qty]: "10000", proc: mill.process, material: price.material, [breakdown ? "tab" : "lens"]: view,
    });
    const url = path + "?" + params;
    assertSearchTarget(url, base, part, price, view);
    for (const [key, value] of [[qty, "100"], [record, "NEWER"], ["proc", "cnc_5axis"], ["material", "PLA"]]) {
      const wrong = new URL(url);
      wrong.searchParams.set(key, value);
      assert.throws(() => assertSearchTarget(wrong, base, part, price, view));
      wrong.searchParams.delete(key);
      assert.throws(() => assertSearchTarget(wrong, base, part, price, view));
    }
    assert.throws(() => assertSearchTarget(url + "&" + record + "=NEWER", base, part, price, view));
    assert.throws(() => assertSearchTarget(url.replace("block", "other"), base, part, price, view));
  }
});

test("a saved fractional price agrees with every exported line to the fourth place", () => {
  const row = (line, line_usd) => ({ ...mill, line, line_usd, unit_cost_usd: "0.0025" });
  const valid = [row("Labor", "0.0013"), row("Machine", "0.0013"), row("Rounding", "-0.0001")];
  const proof = { ...prices, millingUsd: 0.0025 };
  assert.equal(checkUnitColumn(valid, proof), 3);
  for (const broken of [
    valid.slice(0, 2), [...valid, valid[0]], [], [valid[0], row("Machine", "0.0012"), valid[2]],
    [...valid, row("Not in the lines", "0.0000")], [row("Labor", "0.00249")],
    [row("Labor", "'-0.0025")], [row("Labor", "0.0025"), row("Machine", "")],
    [{ ...row("Labor", "0.0025"), quantity: "100" }],
  ]) assert.throws(() => checkUnitColumn(broken, proof));
  assert.equal(expectedUnit(0.004), "$0.004");
  assert.equal(expectedUnit(1.021), "$1.021");
  assert.equal(expectedUnit(10), "$10.00");
});

test("the Make proof catches machine pricing, delivery and cost evidence leaking into the outside choice", () => {
  const shop = { material: "6061", unit: 19.7301, own: 46.71 };
  const view = { amount: "$19.7301", row: "$19.7301", subtitle: "3-axis milling · 6061 · outside · 7–10 days",
    detail: "Job shop · 7–10 days at 100. Your choice, outside" };
  assertSavedShop(view, shop);
  for (const bad of [
    { amount: "$46.71" }, { amount: "$19.73" }, { row: "$46.71" }, { row: "Not priced" },
    { subtitle: "3-axis milling · PA12 · outside · 7–10 days" }, { subtitle: "6061 · in-house · 7–10 days" },
    { subtitle: "6061 · outside · 2–3 days" }, { detail: "2–3 days" },
    { detail: view.detail + " Could be $38.52–$55.42" }, { detail: view.detail + " Fixture mill" },
  ]) assert.throws(() => assertSavedShop({ ...view, ...bad }, shop));
  const gone = { amount: "Not priced", row: "Not priced", subtitle: "3-axis milling · 6061 · outside",
    detail: "Your choice, outside" };
  assertSavedShop(gone, { ...shop, unit: null });
  for (const bad of [{ amount: view.amount }, { row: "$46.71" }, { detail: view.detail }, { subtitle: view.subtitle }])
    assert.throws(() => assertSavedShop({ ...gone, ...bad }, { ...shop, unit: null }));
});

test("the incomplete-input fixture changes one grade at one quantity and leaves the record alone", () => {
  const other = { ...mill, material: "6061", quantity: 100, line_items: { material: 12.12 } };
  const priced = { ...other, quantity: 10000, line_items: { material: 11, labor: 1.12 } };
  const detail = { id: "M", result: { estimates: [other, priced] } };
  const before = structuredClone(detail);
  const shown = gapResponse(detail, priced);
  assert.deepEqual(detail, before);
  assert.deepEqual(shown.result.estimates, [other, { ...priced, line_items: { material: 0.004, labor: 0 } }]);
  for (const bad of [{ material: "6063" }, { quantity: 1 }, { process: "fdm" }, { unit_cost_usd: 4 }])
    assert.throws(() => gapResponse(detail, { ...priced, ...bad }));
  assert.throws(() => gapResponse({ result: { estimates: [priced, priced] } }, priced));
});

test("a changed estimate must show the old pick separately from the cheaper offer", () => {
  const prices = { own: 46.7115, unit: 19.7301 };
  const actual = {
    reason: "ScaleCAD’s pick: Review the saved pick. Compare $46.7115 each on your mill with milling outside at $19.7301 each.",
    headline: "$19.7301", row: "$19.7301", source: "Job shop · no range",
    by: "cheapest that works at 100, 3-axis milling at a job shop · 7–10 days · ScaleCAD’s pick: 3-axis milling, $46.7115 · 2–3 days",
  };
  assertReviewedShop(actual, prices);
  for (const change of [
    { reason: "Made on your mill, $26.9814 less than milling outside." },
    { reason: actual.reason.replace("19.7301", "19.73") },
    { headline: "$46.7115" }, { row: "$19.73" }, { source: "±50%" },
    { by: actual.by.split(" · ScaleCAD")[0] }, { by: actual.by.replace("7–10", "2–3") },
  ]) assert.throws(() => assertReviewedShop({ ...actual, ...change }, prices));
});
