import assert from "node:assert/strict";
import { test } from "node:test";
import { assertTransfer, expectedPrices } from "./first-cost.mjs";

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
