import { test } from "node:test";
import assert from "node:assert/strict";
import type { CostEstimate, CostReport } from "@/lib/api";
import { buildMethods, chartModel, cheapestAt, decideOptions, methodWhy } from "./model.ts";
import { enginePick, pairAt } from "./choice.ts";
import { recheckSummary } from "./recheck-words.ts";
import { cheapestWorkableAt, routeOptions, wayTable } from "../records/facts.ts";
import { compareByQty, crossText, decisionSummary, methodsAt } from "../workbench/derive.ts";
import { deriveBreakeven, recommendAt, sampleQuantities } from "../../../lib/breakeven.ts";
import { workspaceSelection } from "../../../lib/cost-views.ts";

// Synthetic saved report using the ce-07 prices in backend/tests/test_cost_engineer_pocket_block.py.
const quantity = 10000;
const mill: CostEstimate = {
  process: "cnc_3axis", material: "Mild Steel", quantity, unit_cost_usd: 27.84,
  fixed_cost_usd: 0, variable_cost_usd: 27.84, est_error_band_pct: 50,
  dfm_ready: true, dfm_verdict: "pass", dfm_blockers: [], dfm_score: 1,
  line_items: {}, drivers: [], lead_time: { low_days: 4, high_days: 6, mid_days: 5, components: {}, capacity: {} },
};
const forging = { ...mill, process: "forging", unit_cost_usd: 19.03, variable_cost_usd: 19.03 };
const blank = { ...forging, finish_machining_excluded: { per_part_usd: 13.37, once_usd: 96.25, source: "Every face, upper bound" } };
const pick = { ...forging, lead_low_days: 4, lead_high_days: 6 };
function saved(tool: CostEstimate): CostReport {
  return {
    filename: "pocket-block.step", material_class: "steel", status: "OK", reason: null,
    geometry: { volume_cm3: 37.9, surface_area_cm2: 106.92, bbox_mm: [20, 40, 60], watertight: true, face_count: 179296 },
    quantities: [quantity], estimates: [tool, mill], assumptions: [], notes: [], engine_feasibility: [],
    decision: {
      make_now_process: mill.process, make_now_material: mill.material,
      tooling_process: forging.process, crossover_qty: 5000, tooling_dfm_ready: true,
      recommendation: { [quantity]: pick }, if_redesigned: {}, note: "",
      options: { [quantity]: {
        in_house: { ...pick, low_usd: 10, high_usd: 30 }, outside: null, pick: "in_house", basis: "in_house_only",
      } },
    },
  };
}

test("Part keeps finishing outside the price until the route includes it", () => {
  const cost = saved(blank);
  const methods = buildMethods({ cost, validation: null, machines: [] });
  assert.equal(cheapestAt(methods, quantity)?.code, mill.process);
  assert.match(methodWhy(methods.find((m) => m.code === "forging")!, "steel"), /finish machining/i);
  assert.deepEqual(chartModel(methods, [quantity], quantity, null, null).lines.map((l) => l.code), [mill.process]);
  assert.equal(decideOptions(methods, cost, quantity, 0).find((o) => o.kind === "acquire")?.off, true);
  assert.equal(enginePick(cost, quantity), null);
  assert.equal(pairAt(cost, quantity), null);
  assert.doesNotMatch(recheckSummary(null, cost, quantity, null), /\$19\.03/);
  assert.equal(enginePick(saved(forging), quantity)?.process, "forging");
});

test("Compare withholds the blank and its delta, and keeps the price on the complete side", () => {
  for (const tool of [blank, { ...forging, spec_excluded: true }]) {
    const cost = saved(tool);
    const row = wayTable(cost, saved(forging), quantity).find((r) => r.process === forging.process)!;
    assert.equal(row.a?.usd, null);
    assert.equal(row.a?.state, tool === blank ? "incomplete" : "out");
    assert.equal(row.b?.usd, 19.03);
    assert.equal(row.pct, null);
    assert.equal(cheapestWorkableAt(cost, quantity)?.usd, 27.84);
    assert.deepEqual(routeOptions(cost, quantity), []);
  }
});

test("Cost breakdown excludes blank prices from comparison, tooling and copied text", () => {
  const cost = saved(blank);
  assert.deepEqual(methodsAt(cost, quantity).map((m) => m.unit), [27.84]);
  assert.deepEqual(compareByQty(cost).rows.map((r) => r.process), [mill.process]);
  assert.equal(crossText(cost), "No tooling crossover");
  assert.doesNotMatch(decisionSummary(cost, null, quantity), /\$19\.03|pays off/);
  assert.equal(recommendAt(deriveBreakeven(cost)!, quantity)?.unitCost, 27.84);
  assert.equal(recommendAt(deriveBreakeven(saved(forging))!, quantity)?.unitCost, 19.03);
});

test("a valid lot cannot restore a blocked price at a different quantity", () => {
  const cost = saved({ ...forging, quantity: 25, spec_excluded: true });
  cost.estimates.push(forging);
  cost.quantities.unshift(25);
  const curve = deriveBreakeven(cost)!;
  assert.equal(workspaceSelection(cost, null, undefined, cost.estimates[0]).recommendation, null);
  assert.equal(recommendAt(curve, 25)?.unitCost, 27.84);
  assert.ok(sampleQuantities(curve, 2).includes(25));
  assert.equal(recommendAt(curve, quantity)?.unitCost, 19.03);
});

test("Reopened work keeps missing operations out of the chart and sourcing choices", () => {
  for (const hold of [{ route_complete: false }, { missing_operations: ["setup"] }]) {
    const cost = saved({ ...forging, ...hold });
    const methods = buildMethods({ cost, validation: null, machines: [] });
    assert.equal(cheapestAt(methods, quantity)?.code, mill.process);
    assert.deepEqual(chartModel(methods, [quantity], quantity, null, null).lines.map((l) => l.code), [mill.process]);
    assert.equal(enginePick(cost, quantity), null);
    assert.equal(pairAt(cost, quantity), null);
    assert.equal(cheapestWorkableAt(cost, quantity)?.usd, 27.84);
    const withheld = methods.find((m) => m.code === "forging")!;
    assert.equal(withheld.verdict, "out");
    assert.match(methodWhy(withheld, "steel"), /required operations/i);
  }
});
