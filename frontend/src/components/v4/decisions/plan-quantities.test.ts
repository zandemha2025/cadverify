import { test } from "node:test";
import assert from "node:assert/strict";
import { projectionSummary, quantityRequest, quantitySummary } from "./plan-quantities.ts";

const stock = { on_hand: "10", reserved: "2", demand: "11" };
const pairs = { pairs: "61", yield_percent: "90" };

test("a blank or incomplete count cannot silently turn into zero", () => {
  for (const raw of ["", " ", "1.5", "-2", "1e2", "1,234", "0x10", "١٢", "100000001", "0".repeat(500)]) {
    const result = quantityRequest("stock", { ...stock, reserved: raw }, null);
    assert.equal(result.issue?.field, "reserved");
  }
  assert.deepEqual(quantityRequest("stock", { ...stock, reserved: "0" }, null), {
    request: { kind: "stock", on_hand: 10, reserved: 0, demand: 11 },
  });
});

test("switching modes retains the draft but sends only the active units and explicit reference", () => {
  const draft = { ...stock, ...pairs, capacity: "  " };
  assert.deepEqual(quantityRequest("stock", draft, { id: "part-1", version: 2 }), {
    request: { kind: "stock", on_hand: 10, reserved: 2, demand: 11, usage_id: "part-1", usage_version: 2 },
  });
  assert.deepEqual(quantityRequest("pairs", draft, null), {
    request: { kind: "pairs", demand: 61, yield_percent: 90, capacity: null },
  });
  assert.deepEqual(quantityRequest("pairs", { ...draft, capacity: "0" }, null), {
    request: { kind: "pairs", demand: 61, yield_percent: 90, capacity: 0 },
  });
  assert.deepEqual(draft, { ...stock, ...pairs, capacity: "  " });
});

test("a missing yield or a bad capacity blocks only the affected calculation", () => {
  for (const yield_percent of ["", "0", "90.1", "101", "80%", "0090"]) {
    const result = quantityRequest("pairs", { ...pairs, yield_percent }, null);
    assert.equal(result.issue?.field, "yield_percent");
  }
  const result = quantityRequest("pairs", { ...pairs, capacity: "unknown" }, null);
  assert.equal(result.issue?.field, "capacity");
});

test("summaries distinguish unmet reservations and unknown capacity from a confirmed fit", () => {
  const balance = (available: number, gap: number) => quantitySummary({ kind: "stock", result: { available, gap } });
  const starts = (short_starts: number | null) => quantitySummary({ kind: "pairs", result: { starts: 68, short_starts } });
  assert.equal(balance(8, 3), "8 pieces available. 3 pieces short.");
  assert.equal(balance(-1, 4), "Reservations exceed stock by 1 piece. 4 pieces short in total.");
  assert.equal(balance(1, 0), "1 piece available. No shortage.");
  assert.equal(starts(null), "68 starts needed. Capacity unknown.");
  assert.equal(starts(3), "68 starts needed. 3 starts over capacity.");
  assert.equal(starts(0), "68 starts needed. Within the capacity entered.");
});

const day = { day: "2", confirmed_receipts: "0", additional_demand: "5", unconfirmed_receipts: "10" };
const shift = { minutes: "480", setup_minutes: "30", minutes_per_start: "7" };

test("a schedule keeps unconfirmed arrivals separate from known receipts", () => {
  const schedule = [day, { ...day, day: "3", unconfirmed_receipts: "" }];
  const result = quantityRequest("stock", stock, null, { schedule });
  assert.equal(result.request?.kind, "stock");
  assert.deepEqual(result.request.schedule, [
    { day: 2, confirmed_receipts: 0, additional_demand: 5, unconfirmed_receipts: 10 },
    { day: 3, confirmed_receipts: 0, additional_demand: 5 },
  ]);
  for (const row of [
    { ...day, day: "0" }, { ...day, day: "3651" }, { ...day, confirmed_receipts: "" },
    { ...day, unconfirmed_receipts: "-1" }, { ...day, additional_demand: "" },
  ]) assert.ok(quantityRequest("stock", stock, null, { schedule: [row] }).issue);
  assert.ok(quantityRequest("stock", stock, null, { schedule: [day, day] }).issue);
  assert.ok(quantityRequest("stock", stock, null, { schedule: [day, { ...day, day: "1" }] }).issue);
  const full = Array.from({ length: 365 }, (_, i) => ({ ...day, day: String(i + 1) }));
  const limit = quantityRequest("stock", stock, null, { schedule: full });
  assert.equal(limit.request?.kind, "stock");
  assert.equal(limit.request.schedule?.length, 365);
  assert.ok(quantityRequest("stock", stock, null, { schedule: [...full, { ...day, day: "366" }] }).issue);
});

test("shift time replaces manual capacity and never uses a hidden field or a default", () => {
  const result = quantityRequest("pairs", { ...pairs, capacity: "70" }, null, { shift });
  assert.deepEqual(result.request, {
    kind: "pairs", demand: 61, yield_percent: 90, capacity: null,
    shift: { minutes: 480, setup_minutes: 30, minutes_per_start: 7 },
  });
  for (const changed of [
    { minutes: "1441" }, { setup_minutes: "481" }, { setup_minutes: "" },
    { minutes_per_start: "0" }, { minutes_per_start: "1.5" }, { minutes_per_start: "1441" },
  ]) assert.ok(quantityRequest("pairs", pairs, null, { shift: { ...shift, ...changed } }).issue);
  const closed = { ...shift, minutes: "0", setup_minutes: "0" };
  const zero = quantityRequest("pairs", pairs, null, { shift: closed });
  assert.equal(zero.request?.kind, "pairs");
  assert.equal(zero.request.shift?.minutes, 0);
  assert.deepEqual(quantityRequest("pairs", { ...pairs, capacity: "70" }, null, { shift, manual: true }), {
    request: { kind: "pairs", demand: 61, yield_percent: 90, capacity: 70 },
  });
  assert.deepEqual(quantityRequest("stock", stock, null, { shift }), quantityRequest("stock", stock, null));
  assert.deepEqual(quantityRequest("pairs", pairs, null, { schedule: [day] }), quantityRequest("pairs", pairs, null));
});

test("an early shortage remains visible after recovery and a closed shift stays explicit", () => {
  const timeline = [{ day: 12, balance: 7, gap: 0 }];
  const stock = { available: 8, gap: 1, timeline, first_shortage_day: 0, closing_balance: 7 };
  assert.equal(quantitySummary({ kind: "stock", result: stock }), "Day 0 · 8 pieces available. 1 piece short.");
  assert.equal(projectionSummary({ kind: "stock", result: stock }),
    "First shortage on day 0. Closing balance 7.");
  assert.equal(projectionSummary({ kind: "stock", result: { ...stock, gap: 0, first_shortage_day: null } }),
    "No shortage on the entered days. Closing balance 7.");
  assert.equal(projectionSummary({ kind: "pairs", result: { starts: 68, short_starts: 68, shift_capacity: 0 } }),
    "0 starts fit after setup.");
  assert.equal(projectionSummary({ kind: "pairs", result: { starts: 68, short_starts: null } }), "");
});
