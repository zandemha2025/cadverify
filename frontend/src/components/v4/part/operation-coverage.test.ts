import { test } from "node:test";
import assert from "node:assert/strict";
import { recommendedEstimate, supportsPick, supportsProcessLabel, toolingCrossover } from "./operation-coverage.ts";

const q = 10000;
const mill = { process: "cnc_3axis", material: "Aluminum", unit_cost_usd: 27.84 };
const owned = { ...mill, quantity: q };
const outside = { ...mill, same_process: true, unit_cost_usd: 19.73 };
const pick = { ...mill, same_process_outside: true, in_house: false, unit_cost_usd: 19.73 };
const slim = { estimates: [owned], decision: { recommendation: { [q]: pick } } };
const option = { pick: "outside" as const, in_house: mill, outside };
const full = { ...slim, decision: { ...slim.decision, options: { [q]: option } } };

test("a same-process outside recommendation has its own price and no owned-machine evidence", () => {
  for (const report of [slim, full]) {
    assert.ok(supportsPick(report, q, pick));
    assert.ok(supportsProcessLabel(report, q, pick));
    assert.equal(recommendedEstimate(report.estimates, q, pick), undefined);
    assert.equal(recommendedEstimate(report.estimates, q, outside), undefined);
    assert.equal(recommendedEstimate(report.estimates, q, { ...pick, unit_cost_usd: 27.84 }), undefined);
  }
  assert.ok(supportsPick(full, q, outside));
  assert.equal(recommendedEstimate(full.estimates, q, mill), owned);
  assert.equal(toolingCrossover({
    estimates: [owned, { ...owned, process: "forging" }],
    decision: { ...full.decision, make_now_process: mill.process, tooling_process: "forging", crossover_qty: 800 },
  }), 800);
});

test("an outside price must match its offer, quantity and eligible route", () => {
  for (const bad of [
    { ...pick, unit_cost_usd: 19.74 }, { ...pick, material: "Steel" },
    { ...pick, missing_operations: ["finish"] }, { ...pick, in_house: true },
  ]) assert.equal(supportsPick(full, q, bad), false);
  for (const side of [
    null, { ...outside, same_process: false }, { ...outside, route_complete: false },
    { ...outside, unit_cost_usd: 30 }, { ...outside, material: "Other" },
  ]) {
    const decision = { ...full.decision, options: { [q]: { ...option, outside: side } } };
    assert.equal(supportsPick({ ...full, decision }, q, pick), false);
  }
  const inside = { ...full, decision: { ...full.decision, options: { [q]: { ...option, pick: "in_house" as const } } } };
  assert.equal(supportsPick(inside, q, pick), false);
  assert.ok(supportsPick(inside, q, outside), "a losing job-shop price can still be compared");
  assert.equal(supportsPick(full, 1, pick), false);
  assert.equal(supportsPick({ ...full, estimates: [{ ...owned, spec_excluded: true }] }, q, pick), false);
  assert.equal(supportsPick({ ...full, estimates: [owned, owned] }, q, pick), false);
});

test("only one finished row at the selected grade and lot can support a price", () => {
  const other = { ...owned, unit_cost_usd: 88 };
  for (const rows of [[owned, other], [other, owned], [owned, owned], [other]]) {
    assert.equal(recommendedEstimate(rows, q, mill), undefined);
    assert.equal(supportsPick({ estimates: rows }, q, mill), false);
  }
  assert.equal(recommendedEstimate([{ ...owned, material: "Steel" }, { ...owned, quantity: 1 }, owned], q, mill), owned);
  assert.equal(recommendedEstimate([{ ...owned, material: null }], q, mill), undefined);
  assert.equal(recommendedEstimate([owned], q, { ...mill, route_complete: false }), undefined);
  assert.equal(recommendedEstimate([{ ...owned, environment_excluded: true }], q, mill), undefined);
});

test("calibrated prices can differ by a cent from ratio rounding, never by a general tolerance", () => {
  const calibrated = { ...owned, unit_cost_usd: 5.17, calibration: { hours_factor: 1.1 } };
  const adjusted = { ...mill, unit_cost_usd: 5.16 };
  assert.equal(recommendedEstimate([calibrated], q, adjusted), calibrated);
  assert.equal(recommendedEstimate([{ ...calibrated, calibration: {} }], q, adjusted), undefined);
  assert.equal(recommendedEstimate([{ ...calibrated, calibration: { cost_factor: 1 } }], q, adjusted), undefined);
  assert.equal(recommendedEstimate([{ ...owned, unit_cost_usd: 5.17 }], q, adjusted), undefined);
  assert.equal(recommendedEstimate([calibrated], q, { ...mill, unit_cost_usd: 5.15 }), undefined);
  for (const unit_cost_usd of [0, 0.004, 0.01]) {
    const small = { ...calibrated, unit_cost_usd };
    assert.equal(recommendedEstimate([small], q, { ...mill, unit_cost_usd }), small);
    assert.equal(recommendedEstimate([small], q, { ...mill, unit_cost_usd: unit_cost_usd === 0 ? 0.01 : 0 }), undefined);
  }
});
