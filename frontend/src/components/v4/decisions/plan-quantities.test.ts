import { test } from "node:test";
import assert from "node:assert/strict";
import { quantityRequest, quantitySummary } from "./plan-quantities.ts";

const stock = { on_hand: "10", reserved: "2", demand: "11" };
const pairs = { pairs: "61", yield_percent: "90" };

test("a blank or incomplete count cannot silently turn into zero", () => {
  for (const raw of ["", " ", "1.5", "-2", "1e2", "1,234", "0x10", "١٢", "100000001", "0".repeat(500)]) {
    const result = quantityRequest("stock", { ...stock, reserved: raw }, null);
    assert.ok("issue" in result && result.issue.field === "reserved");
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
    assert.ok("issue" in result && result.issue.field === "yield_percent");
  }
  const result = quantityRequest("pairs", { ...pairs, capacity: "unknown" }, null);
  assert.ok("issue" in result && result.issue.field === "capacity");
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
