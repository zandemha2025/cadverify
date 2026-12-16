/**
 * Unit tests for the pure cost-views derivations (frontend/src/lib/cost-views.ts).
 *
 * Runs on the repo's zero-dependency runner: `node --test` with native TS type
 * stripping (see package.json "test"). No vitest/jest.
 *
 * This is the shared lens layer every role-aware workspace view (Decision /
 * Glass Box / Compare / Routing) binds to — it had ZERO tests before this file.
 *
 * Proves:
 *   (a) the override-key mapping (assumption + driver) is exactly the CLI's
 *       --set surface, and refuses anything outside that allowlist;
 *   (b) parseDriverRate reads the engine's OWN verbatim rate string back and
 *       returns null (never a fabricated number) when it can't parse one —
 *       the cost-views analog of the "—" not-fake-zero contract used
 *       elsewhere (see cost-decision.test.ts's formatUnitCostDelta);
 *   (c) fmtAssumptionValue formats every unit the engine speaks;
 *   (d) pickEstimate snaps to the nearest costed quantity and returns null
 *       (not a fake estimate) for an uncosted process;
 *   (e) parseCalibration never invents a shop name: null when nothing is
 *       calibrated, the real name when a note says so, and an honest
 *       "your shop profile" fallback only when SHOP-tagged rates exist
 *       without a note;
 *   (f) comparison rows and blockers preserve real report evidence,
 *       sorted cheapest-at-high-volume first.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assumptionOverrideKey,
  canOverrideAssumption,
  driverOverrideKey,
  canOverrideDriver,
  driverRateLabel,
  driverRateUnit,
  parseDriverRate,
  costedProcesses,
  costedQuantities,
  pickEstimate,
  estimateHalfWidth,
  fmtAssumptionValue,
  parseCalibration,
  buildCompareRows,
  blockersByProcess,
  costOverrideError,
  workspaceDfmSummary,
  workspaceSelection,
  buildAnswerSummary,
} from "./cost-views.ts";
import { qtyToPos } from "./breakeven.ts";
import type { CostReport, CostEstimate, CostAssumption, CostDriver, CostDecision, ValidationResult } from "@/lib/api";

test("cost overrides reject malformed and impossible values, retaining valid zero rates", () => {
  for (const [name, value] of [
    ["labor_rate", "-35"], ["machine_cost", "-1"], ["material_cost", "-1"],
    ["margin", "-2"], ["overhead", "-1"], ["utilization", "0"],
    ["utilization", "1.1"], ["stock_allowance", "0.9"],
    ["daily_machine_hours", "25"], ["daily_machine_hours", "0"],
    ["n_cavities", "1.5"], ["n_cavities", "0"],
    ["labor_rate", "35oops"], ["labor_rate", "Infinity"], ["labor_rate", ""],
  ]) assert.ok(costOverrideError(name, value), `${name}=${value}`);
  for (const [name, value] of [["labor_rate", "0"], ["margin", ".25"],
    ["utilization", ".1"], ["stock_allowance", "1"], ["n_cavities", "2"],
    ["daily_machine_hours", "24"]]) assert.equal(costOverrideError(name, value), null);
});

/* ---- fixture helpers -------------------------------------------- */

function leadTime(): CostEstimate["lead_time"] {
  return { low_days: 5, high_days: 10, mid_days: 7, components: {}, capacity: {} };
}

function est(over: Partial<CostEstimate> & Pick<CostEstimate, "process" | "quantity" | "unit_cost_usd">): CostEstimate {
  return {
    material: "aluminum-6061",
    fixed_cost_usd: 0,
    variable_cost_usd: 0,
    est_error_band_pct: 10,
    dfm_ready: true,
    dfm_verdict: "pass",
    dfm_score: 90,
    dfm_blockers: [],
    line_items: {},
    drivers: [],
    lead_time: leadTime(),
    ...over,
  };
}

function assumption(over: Partial<CostAssumption> & Pick<CostAssumption, "name">): CostAssumption {
  return { value: 0, unit: "", provenance: "DEFAULT", source: "", ...over };
}

function driver(over: Partial<CostDriver> & Pick<CostDriver, "name">): CostDriver {
  return { value: 0, unit: "", provenance: "DEFAULT", source: "", error_band_pct: null, ...over };
}

function report(over: Partial<CostReport>): CostReport {
  return {
    filename: "part.stl",
    status: "OK",
    reason: null,
    geometry: {
      volume_cm3: 10,
      surface_area_cm2: 60,
      bbox_mm: [50, 50, 20],
      watertight: true,
      face_count: 1000,
    },
    material_class: "aluminum",
    quantities: [],
    estimates: [],
    engine_feasibility: [],
    notes: [],
    assumptions: [],
    decision: null,
    ...over,
  };
}

test("workspace verdict follows the cost route, keeping advisories and unknowns honest", () => {
  const validation: ValidationResult = {
    filename: "hole.step", file_type: "step", overall_verdict: "pass", best_process: "wire_edm",
    analysis_time_ms: 1, geometry: {} as ValidationResult["geometry"], segments: [],
    universal_issues: [], priority_fixes: [], process_scores: [
      { process: "wire_edm", score: 1, verdict: "pass", issues: [], recommended_material: null,
        recommended_machine: null, estimated_cost_factor: null },
      { process: "cnc_5axis", score: .8, verdict: "issues", recommended_material: null,
        recommended_machine: null, estimated_cost_factor: null,
        issues: [{ code: "UNDERCUT", severity: "warning", message: "Verify tool clearance", fix_suggestion: null }] },
    ],
  };
  const route = est({ process: "cnc_5axis", quantity: 1, unit_cost_usd: 195.59, dfm_verdict: "issues" });
  const cost = report({ decision: decision({ make_now_process: "cnc_5axis" }), estimates: [route] });
  assert.deepEqual(workspaceDfmSummary(cost, validation), { process: "cnc_5axis", verdict: "issues" });
  assert.deepEqual(workspaceDfmSummary(null, validation), { process: "wire_edm", verdict: "pass" });
  assert.deepEqual(workspaceDfmSummary(report({}), validation), { process: null, verdict: "unknown" });
  cost.decision!.make_now_process = "not_evaluated";
  assert.equal(workspaceDfmSummary(cost, validation).verdict, "unknown");
  cost.decision!.make_now_process = "cnc_5axis";
  assert.equal(workspaceDfmSummary(cost, null).verdict, "issues", "cost advisories survive absent validation");
  route.dfm_verdict = "pass";
  assert.equal(workspaceDfmSummary(cost, null).verdict, "unknown");
  route.dfm_blockers = ["Tool cannot reach"];
  assert.equal(workspaceDfmSummary(cost, validation).verdict, "fail");
  route.dfm_blockers = [];
  validation.universal_issues = [{ code: "OPEN", severity: "error", message: "Open mesh", fix_suggestion: null }];
  assert.equal(workspaceDfmSummary(cost, validation).verdict, "fail");
  validation.universal_issues = [];
  validation.process_scores[1].verdict = "fail";
  assert.equal(workspaceDfmSummary(cost, validation).verdict, "fail", "a route failure outranks its warning rows");
  assert.equal(workspaceDfmSummary(report({ status: "GEOMETRY_INVALID" }), null).verdict, "fail");
});

test("workspace verdict matches selected material and routing-only cost evidence", () => {
  const validation = {
    overall_verdict: "pass", best_process: "cnc_3axis", universal_issues: [],
    process_scores: [{ process: "cnc_3axis", verdict: "pass", issues: [] }],
  } as unknown as ValidationResult;
  const aluminum = est({ process: "cnc_3axis", quantity: 1, unit_cost_usd: 1 });
  const steel = est({ process: "cnc_3axis", quantity: 1, unit_cost_usd: 2,
    material: "steel", dfm_verdict: "fail", dfm_ready: false });
  const cost = report({ decision: decision({ make_now_process: "cnc_3axis", make_now_material: "steel" }),
    estimates: [aluminum, steel] });
  for (const estimates of [[aluminum, steel], [steel, aluminum]]) {
    cost.estimates = estimates;
    assert.equal(workspaceDfmSummary(cost, validation).verdict, "fail");
  }
  cost.decision!.make_now_material = "aluminum-6061";
  assert.equal(workspaceDfmSummary(cost, validation).verdict, "pass");
  cost.decision!.make_now_material = "missing";
  assert.equal(workspaceDfmSummary(cost, validation).verdict, "unknown");
  cost.decision = null;
  cost.routing = { recommended_process: "cnc_3axis" } as CostReport["routing"];
  assert.equal(workspaceDfmSummary(cost, validation).verdict, "fail");
  steel.environment_excluded = true;
  assert.equal(workspaceDfmSummary(cost, validation).verdict, "pass");
});

test("workspace verdict follows the displayed quantity's route instead of the prototype", () => {
  const cnc = est({ process: "cnc_5axis", material: "6061", quantity: 1, unit_cost_usd: 195.59, dfm_verdict: "issues" });
  const ded = est({ process: "ded", material: "AlSi10Mg", quantity: 100, unit_cost_usd: 30, dfm_verdict: "issues" });
  const cost = report({ decision: decision({ make_now_process: "cnc_5axis", make_now_material: "6061" }), estimates: [cnc, ded] });
  assert.deepEqual(workspaceDfmSummary(cost, null, ded), { process: "ded", verdict: "issues" });
  assert.deepEqual(workspaceDfmSummary(cost, null, null), { process: null, verdict: "unknown" });
});

test("one workspace selection keeps quantity, price, material, evidence and advisory status together", () => {
  const cost = report({ quantities: [1, 100], decision: decision({ make_now_process: "cnc_5axis", make_now_material: "6061" }), estimates: [
    est({ process: "cnc_5axis", material: "6061", quantity: 1, unit_cost_usd: 195.59, dfm_verdict: "issues" }),
    est({ process: "cnc_5axis", material: "6061", quantity: 100, unit_cost_usd: 31, dfm_verdict: "issues" }),
    est({ process: "ded", material: "AlSi10Mg", quantity: 1, unit_cost_usd: 300, dfm_verdict: "issues" }),
    est({ process: "ded", material: "AlSi10Mg", quantity: 100, unit_cost_usd: 30, dfm_verdict: "issues" }),
    est({ process: "excluded", quantity: 100, unit_cost_usd: .01, environment_excluded: true }),
  ] });
  const at100 = workspaceSelection(cost, null);
  assert.equal(at100.quantity, 100);
  assert.equal(at100.recommendation?.unitCost, 30);
  assert.equal(at100.estimate?.material, "AlSi10Mg");
  assert.deepEqual(at100.dfm, { process: "ded", verdict: "issues" });
  const at1 = workspaceSelection(cost, null, 0);
  assert.equal(at1.quantity, 1);
  assert.equal(at1.recommendation?.unitCost, 195.59);
  assert.equal(at1.estimate?.quantity, 1);
  assert.deepEqual(at1.dfm, { process: "cnc_5axis", verdict: "issues" });
  const between = workspaceSelection(cost, null, qtyToPos(at100.breakeven!, 10));
  assert.equal(between.quantity, 10);
  assert.notEqual(between.estimate?.quantity, 10, "interpolation cannot invent exact driver evidence");
  assert.equal(workspaceSelection(report({}), null).recommendation, null);
});

/* ---- (a) override-key mapping ------------------------------------ */

test("assumptionOverrideKey maps rate-card keys 1:1 and rejects the rest", () => {
  for (const k of ["labor_rate", "margin", "overhead", "utilization", "stock_allowance", "daily_machine_hours"]) {
    assert.equal(assumptionOverrideKey(k), k);
  }
  assert.equal(assumptionOverrideKey("n_cavities"), null, "cavities routes elsewhere, not the rate card");
  assert.equal(assumptionOverrideKey("complexity"), null);
  assert.equal(assumptionOverrideKey("region_us"), null);
});

test("canOverrideAssumption allows rate keys and n_cavities only", () => {
  assert.equal(canOverrideAssumption("labor_rate"), true);
  assert.equal(canOverrideAssumption("n_cavities"), true);
  assert.equal(canOverrideAssumption("material_class"), false);
  assert.equal(canOverrideAssumption("region_us"), false);
});

test("driverOverrideKey maps each driver to the underlying RATE it actually re-costs", () => {
  assert.equal(driverOverrideKey("machine_cost", "cnc_milling", "aluminum"), "machine_rate.CNC_MILLING");
  assert.equal(driverOverrideKey("labor_cost", "cnc_milling", "aluminum"), "labor_rate");
  assert.equal(driverOverrideKey("setup_cost", "cnc_milling", "aluminum"), "labor_rate");
  assert.equal(driverOverrideKey("material_cost", "cnc_milling", "aluminum"), "material_price.@aluminum");
  assert.equal(driverOverrideKey("material_cost", "cnc_milling", null), null);
  assert.equal(driverOverrideKey("unknown_driver", "cnc_milling", "aluminum"), null);
});

test("canOverrideDriver allows exactly the four editable driver names", () => {
  for (const d of ["machine_cost", "labor_cost", "setup_cost", "material_cost"]) {
    assert.equal(canOverrideDriver(d), true);
  }
  assert.equal(canOverrideDriver("overhead_cost"), false);
});

test("driverRateLabel/driverRateUnit describe the rate a driver edit sets", () => {
  assert.equal(driverRateLabel("machine_cost"), "machine rate");
  assert.equal(driverRateLabel("labor_cost"), "labor rate");
  assert.equal(driverRateLabel("setup_cost"), "labor rate");
  assert.equal(driverRateLabel("material_cost"), "material price");
  assert.equal(driverRateLabel("unknown"), "rate");

  assert.equal(driverRateUnit("material_cost"), "$/kg");
  assert.equal(driverRateUnit("machine_cost"), "$/hr");
  assert.equal(driverRateUnit("labor_cost"), "$/hr");
});

/* ---- (b) parseDriverRate: read the engine's own string, never fabricate */

test("parseDriverRate reads the rate verbatim out of the engine's source string", () => {
  const machineDriver = driver({ name: "machine_cost", source: "0.8 hr × $30/hr" });
  assert.equal(parseDriverRate(machineDriver), 30);

  const materialDriver = driver({ name: "material_cost", source: "0.42 kg × $7.5/kg" });
  assert.equal(parseDriverRate(materialDriver), 7.5);

  const laborDriver = driver({ name: "labor_cost", source: "1.2 hr × $52/hr" });
  assert.equal(parseDriverRate(laborDriver), 52);
});

test("parseDriverRate returns null (never a guessed rate) when the source can't be parsed", () => {
  const noRate = driver({ name: "machine_cost", source: "flat fee, no rate breakdown" });
  assert.equal(parseDriverRate(noRate), null);

  // wrong unit for the driver kind (material_cost looks for /kg, source only has /hr)
  const wrongUnit = driver({ name: "material_cost", source: "0.42 kg × $7.5/hr" });
  assert.equal(parseDriverRate(wrongUnit), null);
});

/* ---- (c) fmtAssumptionValue: every unit the engine speaks --------- */

test("fmtAssumptionValue formats each assumption unit the way the engine speaks it", () => {
  assert.equal(fmtAssumptionValue({ value: 52, unit: "$/hr" }), "$52/hr");
  assert.equal(fmtAssumptionValue({ value: 1500, unit: "$" }), "$1500");
  assert.equal(fmtAssumptionValue({ value: 1.1, unit: "×" }), "1.1×");
  assert.equal(fmtAssumptionValue({ value: 0.8, unit: "frac" }), "0.8");
  assert.equal(fmtAssumptionValue({ value: 0.8, unit: "" }), "0.8");
  assert.equal(fmtAssumptionValue({ value: 3, unit: "mm" }), "3 mm");
});

/* ---- (d) pickEstimate: nearest-quantity snap, null for unknown ---- */

test("pickEstimate snaps to the costed quantity nearest the requested one", () => {
  const r = report({
    estimates: [
      est({ process: "cnc_milling", quantity: 50, unit_cost_usd: 22 }),
      est({ process: "cnc_milling", quantity: 5000, unit_cost_usd: 2.2 }),
    ],
  });
  assert.equal(pickEstimate(r, "cnc_milling", 40)?.quantity, 50, "closer to 50 than 5000");
  assert.equal(pickEstimate(r, "cnc_milling", 4000)?.quantity, 5000, "closer to 5000 than 50");
  assert.equal(pickEstimate(r, "cnc_milling")?.quantity, 50, "no qty => first costed estimate");
});

test("pickEstimate breaks an exact-midpoint tie toward the first-seen estimate", () => {
  const r = report({
    estimates: [
      est({ process: "cnc_milling", quantity: 100, unit_cost_usd: 10 }),
      est({ process: "cnc_milling", quantity: 200, unit_cost_usd: 6 }),
    ],
  });
  // 150 is equidistant from 100 and 200; reduce()'s strict `<` keeps `best`
  // (the first element) on a tie rather than overwriting it.
  assert.equal(pickEstimate(r, "cnc_milling", 150)?.quantity, 100);
});

function decision(over: Partial<CostDecision> = {}): CostDecision {
  return {
    make_now_process: "cnc_milling",
    make_now_material: "aluminum-6061",
    tooling_process: null,
    tooling_dfm_ready: false,
    crossover_qty: null,
    recommendation: {},
    if_redesigned: {},
    note: "",
    ...over,
  };
}

test("a blocked lot cannot reappear in a selected route, comparison or copied price", () => {
  const ready = est({ process: "sand_casting", quantity: 1, unit_cost_usd: 22 });
  const held = { ...ready, quantity: 10, unit_cost_usd: 9, finish_machining_excluded: { per_part_usd: 6, once_usd: 35, source: "finishing" } };
  const r = report({ estimates: [ready, held], quantities: [1, 10], decision: decision({
    recommendation: { "10": { ...ready, unit_cost_usd: 9, lead_low_days: 3, lead_high_days: 10 } },
  }) });
  const selection = workspaceSelection(r, null, undefined, held);
  assert.equal(selection.recommendation, null);
  assert.equal(pickEstimate(r, "sand_casting", 10), null);
  assert.equal(pickEstimate(r, "sand_casting", 1), ready);
  assert.deepEqual(buildCompareRows(r, 1, 10), []);
  assert.doesNotMatch(buildAnswerSummary(r, null, selection), /\$9\.00|lowest-cost/);
  assert.deepEqual(costedQuantities(r), [1]);
});

test("pickEstimate returns null (never a fabricated estimate) for an uncosted process", () => {
  const r = report({ estimates: [est({ process: "cnc_milling", quantity: 50, unit_cost_usd: 22 })] });
  assert.equal(pickEstimate(r, "die_casting", 50), null);
  assert.equal(pickEstimate(r, "die_casting"), null);
});

test("compare cells preserve measured endpoints and never turn asymmetric ranges into a ± label", () => {
  const confidence = {
    low_usd: 9, high_usd: 14, point_usd: 10, level: 0.8, method: "measured-residual" as const,
    validated: false, n_samples: 8, half_width_pct: 40, basis: "synthetic", label: "±40%",
  };
  const a = est({ process: "cnc_milling", quantity: 50, unit_cost_usd: 10, confidence });
  const b = est({ process: a.process, quantity: 100, unit_cost_usd: 8, est_error_band_pct: 12.4 });
  const [comparison] = buildCompareRows(report({ estimates: [a, b] }), 50, 100);
  assert.equal(comparison.a.halfWidthPct, null);
  assert.equal(comparison.a.range, "$9.00–$14.00 · Based on synthetic data");
  assert.equal(comparison.b.halfWidthPct, 12.4);
  assert.equal(comparison.b.range, null);
  assert.equal(estimateHalfWidth({ ...a, confidence: { ...confidence, validated: true } }), null);
});

test("a percentage needs matching endpoints or an explicit legacy band", () => {
  const e = est({ process: "cnc_milling", quantity: 50, unit_cost_usd: 10, est_error_band_pct: 25 });
  const confidence = {
    low_usd: 8, high_usd: 12, point_usd: 10, level: 0.8, method: "assumption-band" as const,
    validated: false, n_samples: 0, half_width_pct: 20, basis: "assumption", label: "assumption",
  };
  assert.equal(estimateHalfWidth({ ...e, confidence }), 20);
  assert.equal(estimateHalfWidth({ ...e, confidence: { ...confidence, half_width_pct: 14.7 } }), null);
  assert.equal(estimateHalfWidth({ ...e, confidence: { ...confidence, high_usd: NaN } }), null);
  assert.equal(estimateHalfWidth({ ...e, est_error_band_pct: undefined as unknown as number }), null);
});

/* ---- (e) parseCalibration: never invent a shop name --------------- */

test("parseCalibration reads shopName/source straight off the 'calibrated to shop' note", () => {
  const r = report({
    notes: ["This report was calibrated to shop 'Acme Precision'. Source: shop_profile.json"],
    assumptions: [
      assumption({ name: "labor_rate", value: 48, unit: "$/hr", provenance: "SHOP", source: "shop_profile.json" }),
      assumption({ name: "margin", value: 1.15, unit: "×", provenance: "DEFAULT", source: "generic default" }),
    ],
  });
  const view = parseCalibration(r);
  assert.equal(view.shopName, "Acme Precision");
  assert.equal(view.source, "shop_profile.json");
  assert.equal(view.shopRates.length, 1);
  assert.equal(view.shopRates[0].display, "$48/hr");
  assert.equal(view.defaultRates.length, 1);
  assert.equal(view.defaultRates[0].display, "1.15×");
});

test("parseCalibration reads shopName null (not fabricated) when nothing is calibrated", () => {
  const r = report({
    notes: [],
    assumptions: [assumption({ name: "labor_rate", value: 40, unit: "$/hr", provenance: "DEFAULT" })],
  });
  const view = parseCalibration(r);
  assert.equal(view.shopName, null, "no fabricated shop name when every rate is generic");
  assert.equal(view.shopRates.length, 0);
  assert.equal(view.defaultRates.length, 1);
});

test("parseCalibration falls back to an honest 'your shop profile' label when rates are SHOP-tagged but there's no note", () => {
  const r = report({
    notes: [],
    assumptions: [assumption({ name: "labor_rate", value: 48, unit: "$/hr", provenance: "SHOP" })],
  });
  const view = parseCalibration(r);
  assert.equal(view.shopName, "your shop profile", "still honestly flagged as calibrated, just unnamed");
});

test("ce-16: the org's published rate card ($58/h, rate_card v1) is not read as a shop profile", () => {
  const r = report({
    notes: [],
    assumptions: [assumption({ name: "labor_rate", value: 58, unit: "$/hr", provenance: "SHOP", source: "$58/h labor rate from your rates v1", rate_card: 1 } as never)],
  });
  const view = parseCalibration(r);
  assert.equal(view.shopName, null, "the breakdown's rates pill reads 'yours v1', not 'your shop profile'");
  assert.equal(view.shopRates.length, 0);
});

/* ---- (f) buildCompareRows / blockersByProcess ---------------------- */

test("buildCompareRows builds one row per costed process, sorted cheapest-at-high-volume first", () => {
  const r = report({
    estimates: [
      est({ process: "cnc_milling", quantity: 50, unit_cost_usd: 42.5, dfm_ready: true }),
      est({ process: "cnc_milling", quantity: 5000, unit_cost_usd: 12, dfm_ready: true }),
      est({ process: "injection_molding", quantity: 50, unit_cost_usd: 400, dfm_ready: false, dfm_blockers: ["needs draft angle"] }),
      est({ process: "injection_molding", quantity: 5000, unit_cost_usd: 3.1, dfm_ready: false }),
    ],
  });
  const rows = buildCompareRows(r, 50, 5000);
  assert.equal(rows.length, 2);
  // injection_molding (3.1 at high volume) beats cnc_milling (12) => sorted first
  assert.equal(rows[0].process, "injection_molding");
  assert.equal(rows[0].b.unitCost, 3.1);
  assert.equal(rows[0].b.redesign, true, "not dfm-ready => flagged as an if-redesigned figure");
  assert.equal(rows[1].process, "cnc_milling");
  assert.equal(rows[1].a.unitCost, 42.5);
  assert.equal(rows[1].a.redesign, false);
});

test("costedProcesses/costedQuantities dedup in first-seen / ascending order respectively", () => {
  const r = report({
    estimates: [
      est({ process: "cnc_milling", quantity: 5000, unit_cost_usd: 12 }),
      est({ process: "injection_molding", quantity: 50, unit_cost_usd: 400 }),
      est({ process: "cnc_milling", quantity: 50, unit_cost_usd: 42.5 }),
    ],
  });
  assert.deepEqual(costedProcesses(r), ["cnc_milling", "injection_molding"]);
  assert.deepEqual(costedQuantities(r), [50, 5000]);
});

test("glass-box controls only offer estimates that pickEstimate can return", () => {
  const r = report({ estimates: [
    est({ process: "cnc_milling", quantity: 100, unit_cost_usd: 12 }),
    est({ process: "ded", quantity: 10, unit_cost_usd: 1, environment_excluded: true }),
  ] });
  assert.deepEqual(costedProcesses(r), ["cnc_milling"]);
  assert.deepEqual(costedQuantities(r), [100]);
  for (const process of costedProcesses(r)) assert.ok(pickEstimate(r, process));
});

test("blockersByProcess keeps uncosted findings and supports older estimate-only reports", () => {
  const r = report({
    estimates: [
      est({ process: "cnc_milling", quantity: 50, unit_cost_usd: 42.5, dfm_blockers: [] }),
      est({
        process: "injection_molding",
        quantity: 50,
        unit_cost_usd: 400,
        dfm_blockers: ["needs draft angle", "wall too thin"],
      }),
    ],
  });
  const blockers = blockersByProcess(r);
  assert.equal(Object.keys(blockers).length, 1, "clean process is absent, not blank");
  assert.equal(blockers.injection_molding, "needs draft angle", "first blocker, verbatim");
  assert.equal(blockers.cnc_milling, undefined);
  r.engine_feasibility = [
    { process: "cnc_turning", verdict: "fail", score: 0, costed: false,
      blockers: ["not rotationally symmetric"] },
  ];
  assert.deepEqual(blockersByProcess(r), {
    injection_molding: "needs draft angle",
    cnc_turning: "not rotationally symmetric",
  });
});


test("copied decisions preserve conditional tooling and approximate quantities", () => {
  const cost = report({ filename: "boss.step", quantities: [1, 100],
    decision: decision({ make_now_process: "ded", make_now_material: "AlSi10Mg",
      tooling_process: "sand_casting", tooling_dfm_ready: false, crossover_qty: 2251,
      recommendation: { "1": { process: "ded", material: "AlSi10Mg", unit_cost_usd: 300, dfm_ready: true, dfm_verdict: "issues" },
        "100": { process: "waam", material: "AlSi10Mg", unit_cost_usd: 30, dfm_ready: true, dfm_verdict: "issues" } } }),
    estimates: [est({ process: "ded", material: "AlSi10Mg", quantity: 1, unit_cost_usd: 300, dfm_verdict: "issues" }),
      est({ process: "ded", material: "AlSi10Mg", quantity: 100, unit_cost_usd: 60, dfm_verdict: "issues" }),
      est({ process: "waam", material: "AlSi10Mg", quantity: 1, unit_cost_usd: 500, dfm_verdict: "issues" }),
      est({ process: "waam", material: "AlSi10Mg", quantity: 100, unit_cost_usd: 30, dfm_verdict: "issues" }),
      est({ process: "sand_casting", material: "A356", quantity: 1, unit_cost_usd: 6000, dfm_ready: false, dfm_verdict: "fail" }),
      est({ process: "sand_casting", material: "A356", quantity: 100, unit_cost_usd: 75, dfm_ready: false, dfm_verdict: "fail" })],
  });
  const approximate = buildAnswerSummary(cost, null, workspaceSelection(cost, null));
  assert.match(approximate, /requires redesign/);
  assert.match(approximate, /[Aa]pproximate/);
  assert.match(approximate, /DFM · WAAM: Advisory/);
  assert.doesNotMatch(approximate, /switch to|Manufacturable/);
  const exact = buildAnswerSummary(cost, null, workspaceSelection(cost, null, 0));
  assert.match(exact, /Make by DED.*quantity 1/);
  assert.doesNotMatch(exact, /[Aa]pproximate recommendation/);
  cost.decision!.tooling_dfm_ready = true;
  for (const tool of cost.estimates.filter((e) => e.process === "sand_casting")) {
    tool.dfm_ready = true;
    tool.dfm_verdict = "pass";
  }
  const ready = buildAnswerSummary(cost, null, workspaceSelection(cost, null));
  assert.match(ready, /Estimated Sand Casting crossover/);
  assert.doesNotMatch(ready, /requires redesign|switch to/);
  const missing = { ...cost, estimates: cost.estimates.filter((e) => e.process !== "sand_casting") };
  assert.doesNotMatch(buildAnswerSummary(missing, null, workspaceSelection(missing, null)), /Estimated Sand Casting crossover/);
  cost.decision!.crossover_qty = null;
  assert.match(buildAnswerSummary(cost, null, workspaceSelection(cost, null)), /No tooling crossover/);
  assert.equal(buildAnswerSummary(null, null, workspaceSelection(null, null)), "");
});

test("a job shop recommendation carries its own price and delivery in a copied answer", () => {
  const pick = { process: "cnc_3axis", material: "Aluminum", unit_cost_usd: 19.73, dfm_ready: true, dfm_verdict: "pass",
    lead_low_days: 7, lead_high_days: 10, same_process_outside: true, in_house: false };
  const cost = report({ quantities: [1], decision: decision({ make_now_process: pick.process, make_now_material: pick.material,
    tooling_process: null, crossover_qty: null, recommendation: { "1": pick } }),
    estimates: [est({ process: pick.process, material: pick.material, quantity: 1, unit_cost_usd: 27.84 })] });
  const text = buildAnswerSummary(cost, null, workspaceSelection(cost, null, 0));
  assert.match(text, /job shop.*\$19\.73\/unit, 7-10 days/i);
  assert.doesNotMatch(text, /\$27\.84|lack a finished part price/);
  pick.unit_cost_usd = 0.00245;
  assert.match(buildAnswerSummary(cost, null, workspaceSelection(cost, null, 0)), /job shop.*\$0\.00245\/unit/i);
});
