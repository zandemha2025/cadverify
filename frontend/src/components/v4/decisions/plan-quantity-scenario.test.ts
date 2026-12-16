import { test } from "node:test";
import assert from "node:assert/strict";
import { quantityRequest } from "./plan-quantities.ts";
import { canSaveScenario } from "./simulation.ts";
import {
  comparisonRows,
  draftFromQuantity,
  matchesPreview,
  optionsFromQuantity,
  quantityScenario,
  saveQuantity,
  type QuantityPreview,
} from "./plan-quantity-scenario.ts";

const stock = { kind: "stock", on_hand: 10, reserved: 2, demand: 11 } as const;
const answer = { kind: "stock", result: { available: 8, gap: 3 } } as const;
const use = { usage_id: "001", usage_version: 3 };
const preview: QuantityPreview = {
  sector: "spares",
  quantity_kind: "stock",
  synthetic: true,
  inputs: { quantity: stock },
  ...use,
  input_sha256: "a".repeat(64),
  result_sha256: "b".repeat(64),
  report: {
    status: "hold",
    sector: { ...answer, plan: "hold", scope_eligible: false },
    portfolio: null,
  },
};

test("only the entered quantities and exact use reference go to the scenario calculator", () => {
  assert.deepEqual(quantityScenario({ ...stock, ...use }), {
    sector: "spares", inputs: { quantity: stock }, ...use,
  });
  const pairs = { kind: "pairs", demand: 61, yield_percent: 90, capacity: null } as const;
  assert.deepEqual(quantityScenario(pairs), { sector: "tooling", inputs: { quantity: pairs } });
  assert.deepEqual(draftFromQuantity(pairs), { pairs: "61", yield_percent: "90", capacity: "" });
  assert.deepEqual(draftFromQuantity({ ...pairs, capacity: 0 }), { pairs: "61", yield_percent: "90", capacity: "0" });
  assert.deepEqual(draftFromQuantity(stock), { on_hand: "10", reserved: "2", demand: "11" });
});

test("a different reference, calculation or result cannot confirm a temporary check", () => {
  const request = quantityScenario({ ...stock, ...use });
  assert.equal(matchesPreview(preview, request, answer), true);
  for (const changed of [
    { ...preview, usage_id: "002" },
    { ...preview, usage_version: 4 },
    { ...preview, inputs: { quantity: { ...stock, demand: 12 } } },
    { ...preview, input_sha256: "" },
    { ...preview, result_sha256: "" },
    { ...preview, synthetic: false },
    { ...preview, report: { ...preview.report, portfolio: {} } },
    { ...preview, report: { ...preview.report, sector: { ...preview.report.sector, scope_eligible: true } } },
    { ...preview, report: { ...preview.report, sector: { ...preview.report.sector, result: { available: 8, gap: 4 } } } },
  ]) assert.equal(matchesPreview(changed as QuantityPreview, request, answer), false);
});

test("create and revise keep exact hashes, version and title without adding any price", () => {
  const title = "  خط الإنتاج · 工場  ";
  const values = { inputs: preview.inputs, preview_sha256: preview.input_sha256, title: title.trim() };
  assert.deepEqual(saveQuantity(preview, title), { ...values, ...use, sector: "spares" });
  assert.deepEqual(saveQuantity(preview, title, 7), { ...values, expected_version: 7, usage_version: 3 });
  assert.throws(() => saveQuantity(preview, "   "));
  assert.throws(() => saveQuantity(preview, "A\nB"));
  assert.equal(saveQuantity(preview, "🌱".repeat(160)).title.length, 320);
  assert.throws(() => saveQuantity(preview, "🌱".repeat(161)));
});

test("a read grant, viewer role, past version or inactive use cannot reveal saving actions", () => {
  const linked = { active: true, permissions: ["read", "write"] as const };
  assert.equal(canSaveScenario(true, null, false), true);
  assert.equal(canSaveScenario(true, linked, false), true);
  assert.equal(canSaveScenario(false, linked, false), false);
  assert.equal(canSaveScenario(true, { ...linked, permissions: ["read"] }, false), false);
  assert.equal(canSaveScenario(true, { ...linked, permissions: ["write"] }, false), false);
  assert.equal(canSaveScenario(true, { ...linked, active: false }, false), false);
  assert.equal(canSaveScenario(true, linked, true), false);
});

test("comparison distinguishes zero, omitted capacity and changed yields", () => {
  const before = { kind: "pairs", demand: 61, yield_percent: 90, capacity: null } as const;
  const after = { ...before, yield_percent: 100, capacity: 0 };
  assert.deepEqual(comparisonRows(before, after), [
    ["Expected yield (%)", "90", "100"],
    ["Available starts", "Unknown", "0"],
  ]);
  assert.deepEqual(comparisonRows(stock, { ...stock, reserved: 0 }), [["Reserved pieces", "2", "0"]]);
});

test("a changed future receipt or setup time cannot disappear from the readback", () => {
  const first = { day: 5, confirmed_receipts: 2, additional_demand: 7 };
  const before = { ...stock, schedule: [first] };
  const after = { ...stock, schedule: [{ ...first, unconfirmed_receipts: 0 }] };
  assert.deepEqual(comparisonRows(before, after), [["Day 5 unconfirmed receipts", "Unknown", "0"]]);
  assert.equal(matchesPreview({ ...preview, inputs: { quantity: before } }, quantityScenario({ ...after, ...use })), false);
  const shift = { minutes: 480, setup_minutes: 30, minutes_per_start: 7 };
  const pairs = { kind: "pairs", demand: 61, yield_percent: 90, capacity: null, shift } as const;
  assert.deepEqual(comparisonRows(pairs, { ...pairs, shift: { ...shift, setup_minutes: 0 } }), [
    ["Setup minutes", "30", "0"],
  ]);
});

test("reopening preserves zero, unknown and the selected capacity method", () => {
  const day = { day: 1, confirmed_receipts: 0, additional_demand: 1 };
  const schedule = [day, { ...day, day: 3650, unconfirmed_receipts: 0 }];
  const shift = { minutes: 390, setup_minutes: 13, minutes_per_start: 6 };
  const pairs = { kind: "pairs", demand: 61, yield_percent: 90, capacity: null } as const;
  for (const q of [stock, { ...stock, schedule }, pairs, { ...pairs, shift }, { ...pairs, capacity: 0 }]) {
    assert.deepEqual(quantityRequest(q.kind, draftFromQuantity(q), null, optionsFromQuantity(q)), { request: q });
  }
});

test("a schedule preview must include each requested day before the user can save it", () => {
  const day = { day: 10, confirmed_receipts: 0, additional_demand: 1 };
  const quantity = { ...stock, schedule: [day] };
  const request = quantityScenario({ ...quantity, ...use });
  const result = {
    available: 8, gap: 3, timeline: [{ day: 10, balance: -4, gap: 4 }], first_shortage_day: 0, closing_balance: -4,
  };
  const receipt = { ...preview, inputs: { quantity } };
  const withResult = (r: typeof result) => ({
    ...receipt, report: { ...receipt.report, sector: { ...receipt.report.sector, ...answer, result: r } },
  });
  assert.equal(matchesPreview(withResult(result), request), true);
  const different = quantityScenario({
    ...quantity, ...use, schedule: [{ ...day, unconfirmed_receipts: 0 }],
  });
  assert.equal(matchesPreview(withResult(result), different), false);
  assert.equal(matchesPreview(receipt, request), false);
  assert.equal(matchesPreview(withResult({ ...result, timeline: [{ ...result.timeline[0], day: 11 }] }), request), false);
});

test("a shift preview returns shift capacity and a manual check preserves unknown capacity", () => {
  const pairs = { kind: "pairs", demand: 61, yield_percent: 90, capacity: null } as const;
  const quantity = { ...pairs, shift: { minutes: 390, setup_minutes: 13, minutes_per_start: 6 } };
  const checked = { kind: "pairs", result: { starts: 68, short_starts: null } } as const;
  const shift = { ...checked, result: { starts: 68, short_starts: 6, shift_capacity: 62 } };
  const receipt = {
    ...preview, usage_id: null, usage_version: null, sector: "tooling", quantity_kind: "pairs",
    inputs: { quantity: pairs },
    report: { ...preview.report, sector: { ...checked, plan: "hold", scope_eligible: false } },
  } as const;
  assert.equal(matchesPreview(receipt, quantityScenario(pairs), checked), true);
  const shifted = { ...receipt, inputs: { quantity } };
  assert.equal(matchesPreview(shifted, quantityScenario(quantity)), false);
  const withShift = { ...shifted, report: { ...receipt.report, sector: { ...receipt.report.sector, ...shift } } };
  assert.equal(matchesPreview(withShift, quantityScenario(quantity)), true);
  assert.equal(matchesPreview(receipt, quantityScenario(pairs), shift), false);
});
