import assert from "node:assert/strict";
import test from "node:test";
import type { CostEstimate, CostReport } from "@/lib/api";
import { buildMethods, chartModel } from "./model.ts";
import { costSelection, estimateFor } from "./cost-selection.ts";

const chosen = { process: "cnc_3axis", material: "PA12" };
const pp = { ...chosen, material: "PP" };
const other = { process: "mjf", material: "PA12" };

function price(route: typeof chosen, quantity: number, unit: number, change: Partial<CostEstimate> = {}) {
  return { ...route, quantity, unit_cost_usd: unit, dfm_ready: true, dfm_verdict: "pass", ...change } as CostEstimate;
}

function setup(...estimates: CostEstimate[]) {
  const cost = { estimates, quantities: [10, 100], material_class: "polymer" } as CostReport;
  const methods = buildMethods({ validation: null, cost, machines: [] });
  return { cost, methods };
}

test("a saved grade keeps its own range, chart point and price through order changes", () => {
  const first = price(chosen, 10, 17);
  const next = price(chosen, 100, 6);
  const { methods, cost } = setup(price(pp, 10, 15), first, price(pp, 100, 8), next);
  const start = costSelection(methods, cost, 10, null, chosen);
  assert.equal(start.estimate, first);
  assert.equal(start.reason, "your choice");
  assert.deepEqual(start.ranked.map(m => m.material), ["PP", "PA12"]);
  assert.equal(start.cheapest?.prices.get(10)?.unit_cost_usd, 15);
  const chart = chartModel(start.curves, cost.quantities, 10, start.selected?.key ?? null, null);
  assert.equal(chart.lines.length, 2);
  assert.equal(chart.lines.find(line => line.r === 6)?.cy, chart.y(17));

  const changed = costSelection(methods, cost, 100, null, chosen);
  assert.equal(changed.estimate, next);
  assert.equal(changed.selected?.key, start.selected?.key);
  const override = costSelection(methods, cost, 100, pp, chosen);
  assert.equal(override.estimate?.unit_cost_usd, 8);
  assert.equal(override.reason, "picked here");
  assert.equal(override.recorded?.prices.get(100), next);
});

test("a missing grade stays unpriced when another grade of the process has a price", () => {
  const { methods, cost } = setup(price(chosen, 10, 17), price(chosen, 100, 6, { route_complete: false }), price(pp, 100, 8));
  const missing = costSelection(methods, cost, 100, chosen, null);
  assert.equal(missing.estimate, null);
  assert.match(missing.missing ?? "", /PA12.*100/);
  assert.equal(missing.ranked.length, 1);
  assert.notEqual(missing.ranked[0], missing.selected);
  const chart = chartModel(missing.curves, cost.quantities, 100, missing.selected?.key ?? null, null);
  assert.equal(chart.lines.find(line => line.r === 6)?.cy, null);
  assert.equal(estimateFor(cost, chosen, 100), null);
});

test("a hidden route never borrows confidence from the only visible process", () => {
  const { methods, cost } = setup(price(other, 10, 5), price(chosen, 10, 17));
  const visible = methods.filter(m => m.code === other.process);
  for (const [picked, saved] of [[chosen, null], [null, chosen]]) {
    const selection = costSelection(visible, cost, 10, picked, saved);
    assert.equal(selection.estimate, null);
    assert.match(selection.missing ?? "", /PA12/);
    assert.equal(selection.cheapest?.code, other.process);
    assert.equal(selection.recorded, null);
  }
  assert.equal(costSelection(visible, cost, 10, null, null).estimate?.unit_cost_usd, 5);
});

test("Decision rejects ambiguous, incomplete and redesign-only prices", () => {
  const exact = price(chosen, 10, 17);
  const { cost } = setup(price(pp, 10, 15), exact, price(other, 10, 7), price(chosen, 100, 13));
  assert.equal(estimateFor(cost, chosen, 10), exact);
  assert.equal(estimateFor(cost, null, 10), null);
  for (const change of [
    { spec_excluded: true }, { environment_excluded: true }, { route_complete: false },
    { missing_operations: ["finish"] }, { dfm_ready: false }, { dfm_verdict: "fail" as const },
  ]) assert.equal(estimateFor(setup(price(chosen, 10, 17, change)).cost, chosen, 10), null);
  const ambiguous = setup(exact, price(chosen, 10, 14));
  assert.equal(estimateFor(ambiguous.cost, chosen, 10), null);
  assert.equal(costSelection(ambiguous.methods, ambiguous.cost, 10, chosen, null).estimate, null);
});

test("a cheap grade needing redesign cannot win over a workable one for the same process", () => {
  const blocked = price(pp, 10, 1, { dfm_ready: false, dfm_verdict: "fail" });
  const ready = price(chosen, 10, 17);
  const { methods, cost } = setup(blocked, ready, price(pp, 100, 3));
  const now = costSelection(methods, cost, 10, pp, null);
  assert.equal(now.estimate, blocked);
  assert.equal(now.selected?.verdict, "bad");
  assert.equal(now.cheapest?.prices.get(10), ready);
  const later = costSelection(methods, cost, 100, pp, null);
  assert.equal(later.selected?.verdict, "ok");
  assert.equal(later.cheapest?.material, "PP");
});
