import { test } from "node:test";
import assert from "node:assert/strict";
import type { CostEstimate, CostReport } from "@/lib/api";
import { crossoverSummary } from "../../../lib/cost-decision.ts";
import { makeNowEstimate, prototypeEstimate, toolingEstimate } from "../../../lib/verify/derive.ts";
import { interpUnitCost } from "../../../lib/verify/scrub.ts";
import { chartOf, toolingView } from "../many/tooling.ts";
import { toolingChart } from "../records/facts.ts";
import { buildMethods, chartModel, decideOptions } from "./model.ts";
import { toolingCrossover } from "./operation-coverage.ts";

const mill: CostEstimate = {
  process: "cnc_3axis", material: "Steel", quantity: 10, unit_cost_usd: 27.84,
  fixed_cost_usd: 0, variable_cost_usd: 27.84, est_error_band_pct: 50,
  dfm_ready: true, dfm_verdict: "pass", dfm_blockers: [], dfm_score: 1,
  line_items: {}, drivers: [], lead_time: { low_days: 4, high_days: 6, mid_days: 5, components: {}, capacity: {} },
};
const tool = { ...mill, process: "forging", unit_cost_usd: 104 };
const blank = { finish_machining_excluded: { once_usd: 96.25, per_part_usd: 13.37, source: "Upper bound" } };
function report(at100: Partial<CostEstimate> = {}): CostReport {
  const pick = { ...mill, lead_low_days: 4, lead_high_days: 6 };
  return {
    filename: "test.step", material_class: "steel", status: "OK", reason: null,
    geometry: { volume_cm3: 38, surface_area_cm2: 107, bbox_mm: [20, 40, 60], watertight: true, face_count: 8 },
    quantities: [10, 100], assumptions: [], notes: [], engine_feasibility: [],
    estimates: [mill, tool, { ...mill, quantity: 100 }, { ...tool, quantity: 100, unit_cost_usd: 19.03, ...at100 }],
    decision: {
      make_now_process: mill.process, make_now_material: mill.material, tooling_process: tool.process,
      crossover_qty: 70, tooling_dfm_ready: true, recommendation: { 10: pick, 100: pick },
      if_redesigned: {}, note: "Forging costs less from 70.",
    },
  };
}

function acquire(cost: CostReport, quantity: number) {
  const methods = buildMethods({ cost, validation: null, machines: [] });
  return decideOptions(methods, cost, quantity, 0).find((o) => o.kind === "acquire")!;
}

test("Acquire cannot save a mill as the forging route, even if another lot of forgings has a price", () => {
  const cost = report(blank);
  const held = acquire(cost, 100);
  assert.equal(held.off, true);
  assert.equal(held.route, null);
  assert.doesNotMatch(held.sub, /crossover|redesign/);
  assert.match(held.sub, /price.*100/);
  assert.deepEqual(acquire(cost, 10).route, { process: "forging", material: "Steel", quantity: 10 });
  assert.equal(acquire(cost, 10).off, false);
  assert.doesNotMatch(acquire(cost, 10).sub, /crossover/);
  const missing = report();
  missing.estimates.pop();
  assert.equal(acquire(missing, 100).off, true);
  assert.equal(toolingEstimate(missing, 100), null);
});

test("Part, Compare and the tooling sheet withhold the same incomplete crossover", () => {
  for (const omission of [blank, { spec_excluded: true }, { environment_excluded: true }, { unit_cost_usd: -1 }]) {
    const cost = report(omission);
    assert.equal(toolingCrossover(cost), null);
    const chart = toolingChart(cost)!;
    assert.deepEqual(chart.tool, [104, null]);
    assert.equal(chart.crossover, null);
    const sheet = toolingView(cost)!;
    assert.deepEqual([...sheet.tool], [[10, 104]]);
    assert.equal(sheet.incomplete, true);
    assert.equal(sheet.crossover, null);
    assert.equal(sheet.note, null);
    assert.equal(toolingEstimate(cost, 100), null);
    assert.doesNotMatch(crossoverSummary(cost.decision, cost), /70/);
  }
});

test("a withheld make price cannot anchor a tooling claim or recommendation", () => {
  const cost = report();
  cost.estimates = cost.estimates.map((e) => e.process === mill.process ? { ...e, spec_excluded: true } : e);
  assert.equal(toolingCrossover(cost), null);
  assert.equal(toolingView(cost)!.make.size, 0);
  assert.doesNotMatch(crossoverSummary(cost.decision, cost), /70|lowest-cost/);
});

test("the complete decision keeps the crossover and the exact tooling route", () => {
  const cost = report();
  assert.equal(toolingCrossover(cost), 70);
  assert.equal(toolingView(cost)!.crossover, 70);
  assert.equal(toolingView(cost)!.incomplete, false);
  assert.equal(toolingChart(cost)!.crossover, 70);
  assert.match(crossoverSummary(cost.decision, cost), /70/);
  assert.deepEqual(acquire(cost, 100).route, { process: "forging", material: "Steel", quantity: 100 });
  assert.equal(toolingEstimate(cost, 100)?.unit_cost_usd, 19.03);
});

test("a historical decision can switch from the mill to a priced tool at higher volume", () => {
  const cost = report();
  cost.decision!.recommendation["100"] = { ...cost.estimates[3], lead_low_days: 4, lead_high_days: 6 };
  assert.equal(toolingCrossover(cost), 70);
  assert.equal(toolingView(cost)!.make.get(100), 27.84);
  assert.deepEqual(toolingChart(cost)!.make, [27.84, 27.84]);
  assert.equal(toolingView(cost)!.tool.get(100), 19.03);
});

test("a legacy make route cannot borrow a different material when its own price is excluded", () => {
  const cost = report();
  cost.decision!.recommendation = {};
  cost.estimates = [{ ...mill, spec_excluded: true }, { ...mill, material: "Other", unit_cost_usd: 1 }, tool];
  assert.equal(makeNowEstimate(cost, 10), null);
  assert.equal(prototypeEstimate(cost), null);
  assert.equal(toolingCrossover(cost), null);
  assert.equal(toolingView(cost)!.make.size, 0);
});

test("price curves and the quantity scrub stop at a withheld lot", () => {
  const cost = report(blank);
  cost.quantities.push(1000);
  cost.estimates.push({ ...tool, quantity: 1000, unit_cost_usd: 12 });
  for (const q of [50, 100, 150]) {
    assert.equal(interpUnitCost(cost, tool.process, q, tool.material).unit, null);
  }
  assert.equal(interpUnitCost(cost, tool.process, 1000).unit, 12);
  const chart = chartOf(toolingView(cost)!, 100);
  assert.doesNotMatch(chart.toolPath, /L/);
  assert.equal(chart.toolDots.length, 2);
  const methods = buildMethods({ cost, validation: null, machines: [] });
  const line = chartModel(methods, cost.quantities, 100, null, null).lines.find((l) => l.code === tool.process)!;
  assert.equal(line.cy, null);
  assert.equal(line.segments.length, 2);
  assert.ok(line.segments.every((s) => !s.includes(" ")));
});
