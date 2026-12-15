/**
 * Cost breakdown derivations: option validation and round trips, the log quantity
 * scale, the decision at a quantity, the chart, findings and the methods
 * matrix, compare tables, history rows and the copied summary.
 * Run: node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test src/components/v4/workbench/derive.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { CostEstimate, CostReport, ValidationResult } from "@/lib/api";
import { selectedGrade, wbHref } from "./cost-url.ts";
import { deriveBreakeven } from "../../../lib/breakeven.ts";
import {
  DEFAULT_FORM,
  QTY_RULE,
  blockerSentence,
  cavProblem,
  changeText,
  chartModel,
  compareByQty,
  compareByRates,
  compactRange,
  rangePosition,
  costedQtys,
  costsAt,
  crossText,
  decadeTicks,
  decisionAt,
  decisionSummary,
  defaultQty,
  displayQty,
  driverValue,
  estimateFor,
  findingRows,
  formToOptions,
  governance,
  provOf,
  historyRows,
  methodMatrix,
  methodsAt,
  breakdownChoice,
  breakdownQuantity,
  nearestQty,
  optionsFromReport,
  optionsToForm,
  posToQ,
  qToPos,
  qtyProblem,
  rateChips,
  redesignNote,
  sameForm,
  scaleMax,
  scenarioLabel,
  threeSource,
  lineRows,
  sumCheck,
} from "./derive.ts";
import { assumptionValue, environmentLabel, findingTitle, qtyListText, shortSource } from "./words.ts";

function est(process: string, quantity: number, unit: number, extra: Partial<CostEstimate> = {}): CostEstimate {
  return {
    process,
    material: process === "wire_edm" ? "API 13Cr" : "SS316L",
    quantity,
    unit_cost_usd: unit,
    fixed_cost_usd: 0,
    variable_cost_usd: unit,
    est_error_band_pct: 50,
    dfm_ready: true,
    dfm_verdict: "issues",
    dfm_score: 0.9,
    dfm_blockers: [],
    line_items: { material: unit * 0.25, machine: unit * 0.75 },
    drivers: [
      { name: "material_cost", value: unit * 0.25, unit: "$", provenance: "DEFAULT", source: "billet × $7/kg", error_band_pct: 5 },
      { name: "machine_cost", value: unit * 0.75, unit: "$", provenance: "SHOP", source: "0.5 hr × $85/hr", error_band_pct: 50 },
    ],
    lead_time: { low_days: 7.7, high_days: 14.3, mid_days: 11, components: {}, capacity: {} },
    ...extra,
  };
}

function report(extra: Partial<CostReport> = {}): CostReport {
  return {
    filename: "bored-block-mm.iges",
    status: "OK",
    reason: null,
    geometry: { volume_cm3: 2.72, surface_area_cm2: 14.3, bbox_mm: [20, 15, 10], watertight: true, face_count: 185386 },
    material_class: "stainless",
    quantities: [1, 10, 100],
    estimates: [
      est("wire_edm", 1, 110, { confidence: { low_usd: 60.5, high_usd: 159.5, point_usd: 110, level: 0.8, method: "assumption-band", validated: false, n_samples: 0, half_width_pct: 45, basis: "±45%", label: "assumption-based, not yet validated" } }),
      est("wire_edm", 10, 16.16),
      est("wire_edm", 100, 14.06),
      est("binder_jetting", 1, 150),
      est("binder_jetting", 10, 15),
      est("binder_jetting", 100, 3.54),
      est("forging", 1, 12121.85, { dfm_ready: false, dfm_blockers: ["114852 sidewall faces (100.0% of sidewall area) below 5.0° draft for forging."] }),
      est("forging", 10, 1227.35, { dfm_ready: false }),
      est("forging", 100, 137.9, { dfm_ready: false }),
    ],
    engine_feasibility: [],
    notes: [],
    assumptions: [
      { name: "labor_rate", value: 52, unit: "$/hr", provenance: "SHOP", source: "loaded shop-floor labor [shop: Midwest Precision CNC]" },
      { name: "margin", value: 0.3, unit: "frac", provenance: "SHOP", source: "markup" },
      { name: "stock_allowance", value: 1.1, unit: "×", provenance: "DEFAULT", source: "CNC stock" },
      { name: "region_labor", value: 1, unit: "×", provenance: "DEFAULT", source: "region MX: labor/machine/setup ×0.7" },
      { name: "n_cavities", value: 2, unit: "cav", provenance: "USER", source: "cavities" },
      { name: "complexity", value: 0, unit: "complex", provenance: "USER", source: "complexity" },
    ],
    decision: {
      make_now_process: "wire_edm",
      make_now_material: "API 13Cr",
      tooling_process: "forging",
      tooling_dfm_ready: false,
      crossover_qty: null,
      recommendation: {
        "1": { process: "wire_edm", material: "API 13Cr", unit_cost_usd: 110, dfm_ready: true, dfm_verdict: "issues", lead_low_days: 7.7, lead_high_days: 14.3 },
        "10": { process: "binder_jetting", material: "SS316L", unit_cost_usd: 15, dfm_ready: true, dfm_verdict: "issues", lead_low_days: 10.5, lead_high_days: 19.5 },
        "100": { process: "binder_jetting", material: "SS316L", unit_cost_usd: 3.54, dfm_ready: true, dfm_verdict: "issues", lead_low_days: 10.5, lead_high_days: 19.5 },
      },
      if_redesigned: {},
      note: "",
    },
    ...extra,
  };
}

test("Workbench leaves incomplete prices out of comparisons, the chart and copied text", () => {
  const hidden = est("binder_jetting", 10, 15, { missing_operations: ["inspection"] });
  const clear = est("wire_edm", 10, 31);
  const r = report({ estimates: [hidden, clear, est("forging", 100, 1, { spec_excluded: true })] });
  assert.deepEqual(costedQtys(r), [10]);
  assert.deepEqual(methodsAt(r, 10).map((m) => m.unit), [31]);
  assert.deepEqual(compareByQty(r).rows.map((m) => m.process), ["wire_edm"]);
  assert.deepEqual(compareByRates([{ id: "base", report: r }], 10).map((m) => m.process), ["wire_edm"]);
  assert.deepEqual(deriveBreakeven(r)?.curves.map((c) => c.process), ["wire_edm"]);
  assert.doesNotMatch(decisionSummary(r, null, 10), /\$15\.00/);
  r.decision!.crossover_qty = 50;
  assert.equal(crossText(r), "No tooling crossover");
  assert.equal(redesignNote(r)?.text, "No finished price is available.");
  assert.doesNotMatch(decisionSummary(r, null, 10), /pays off/);
});

test("a valid lot cannot price a different lot with a missing operation", () => {
  const r = report({
    estimates: [
      est("wire_edm", 10, 1, { route_complete: false }),
      est("wire_edm", 100, 10),
      est("binder_jetting", 10, 15),
    ],
  });
  const be = deriveBreakeven(r)!;
  assert.equal(estimateFor(r, "wire_edm", 10), null);
  assert.equal(decisionAt(r, be, 10)?.unit, 15);
  assert.equal(decisionAt(r, be, 100)?.unit, 10);
  assert.deepEqual(costsAt(be, 10).map((c) => c.process), ["binder_jetting"]);
  r.estimates.pop();
  const matrix = methodMatrix(validation(), r, 10, []);
  assert.equal(matrix.qty, 10);
  assert.equal(matrix.rows.find((e) => e.process === "wire_edm")?.cost, null);
  assert.doesNotMatch(chartModel(be, 10, "wire_edm", 10000).aria, /At 10:/);
});

const issue = (code: string, severity: "error" | "warning" | "info", faces: number[] = [], extra = {}) => ({
  code, severity, message: `${code} message.`, fix_suggestion: null, affected_faces_sample: faces, ...extra,
});

function validation(): ValidationResult {
  return {
    filename: "bored-block-mm.iges",
    file_type: "iges",
    overall_verdict: "issues",
    best_process: "dlp",
    analysis_time_ms: 10,
    geometry: { vertices: 3, faces: 1, volume_mm3: 2717, surface_area_mm2: 1432, bounding_box_mm: [20, 15, 10], is_watertight: true, is_manifold: true, center_of_mass: [0, 0, 0], units: "mm" },
    segments: [],
    universal_issues: [],
    priority_fixes: [],
    process_scores: [
      { process: "wire_edm", score: 0.9, verdict: "issues", recommended_material: null, recommended_machine: null, estimated_cost_factor: null, issues: [issue("CONDUCTIVITY_REQUIRED", "info")] },
      { process: "cnc_3axis", score: 0.8, verdict: "issues", recommended_material: null, recommended_machine: null, estimated_cost_factor: null, issues: [issue("SETUP_ACCESS_UNVERIFIED", "warning", [1, 2])] },
      { process: "forging", score: 0, verdict: "fail", recommended_material: null, recommended_machine: null, estimated_cost_factor: null, issues: [issue("INSUFFICIENT_DRAFT", "error", [3, 4]), issue("SETUP_ACCESS_UNVERIFIED", "warning", [1, 2])] },
      { process: "binder_jetting", score: 0.9, verdict: "issues", recommended_material: null, recommended_machine: null, estimated_cost_factor: null, issues: [] },
    ],
  };
}

test("quantity and cavity rules match the server", () => {
  assert.equal(qtyProblem("50, 5000"), null);
  assert.equal(qtyProblem("1,2,3,4,5,6"), null);
  assert.equal(qtyProblem("1,2,3,4,5,6,7"), QTY_RULE);
  assert.equal(qtyProblem(""), QTY_RULE);
  assert.equal(qtyProblem("0"), QTY_RULE);
  assert.equal(qtyProblem("10000001"), QTY_RULE);
  assert.equal(qtyProblem("2.5"), QTY_RULE);
  assert.equal(cavProblem("1"), null);
  assert.equal(cavProblem(""), "Enter a whole number, 1 or more.");
  assert.equal(cavProblem("0"), "Enter a whole number, 1 or more.");
  assert.equal(cavProblem("1.5"), "Enter a whole number, 1 or more.");
});

test("form round trip keeps the shop and overrides; sameForm ignores spacing", () => {
  const opts = formToOptions({ ...DEFAULT_FORM, qty: " 50 ,5000 ", cav: "3" }, { shop: "midwest", overrides: { labor_rate: 40 } });
  assert.equal(opts.qty, "50,5000");
  assert.equal(opts.cavities, 3);
  assert.equal(opts.shop, "midwest");
  assert.deepEqual(opts.overrides, { labor_rate: 40 });
  assert.ok(sameForm(optionsToForm(opts), { ...DEFAULT_FORM, qty: "50,5000", cav: "3" }));
  assert.ok(!sameForm(optionsToForm(opts), { ...DEFAULT_FORM, qty: "50,5000", cav: "2" }));
});

test("automatic, explicit polymer and returning to automatic are distinct edits", () => {
  const automatic = formToOptions(DEFAULT_FORM);
  assert.equal(automatic.material_class, null);
  const polymer = { ...DEFAULT_FORM, mat: "polymer" };
  assert.ok(!sameForm(DEFAULT_FORM, polymer));
  const declared = formToOptions(polymer, automatic);
  assert.equal(declared.material_class, "polymer");
  assert.ok(sameForm(optionsToForm(declared), polymer));
  assert.equal(formToOptions(DEFAULT_FORM, declared).material_class, null);
});

test("changing quantity on a reopened part carries only a user-declared material", () => {
  for (const [material, source, expected] of [
    ["steel", "CAD", null],
    ["polymer", "DEFAULT", null],
    ["stainless", null, null],
    ["polymer", "USER", "polymer"],
    ["steel", "USER", "steel"],
  ] as const) {
    const saved = report({ material_class: material });
    if (source) saved.assumptions.push({
      name: "material_class", unit: material, value: 0, source: "material",
      provenance: source,
    });
    const opts = optionsFromReport(saved, []);
    assert.equal(opts.material_class, expected, `${source} ${material}`);
    const next = formToOptions({ ...optionsToForm(opts), qty: "120" }, opts);
    assert.equal(next.material_class, expected);
    assert.equal(next.qty, "120");
  }
});

test("options read back off a saved report", () => {
  const o = optionsFromReport(report({ notes: ["Calibrated to shop 'Midwest Precision CNC' (region US): 19 rate(s). Source: export."] }), [
    { id: "midwest-precision-cnc", name: "Midwest Precision CNC", region: "US", source: null },
  ]);
  assert.equal(o.qty, "1,10,100");
  assert.equal(o.material_class, null, "the saved result has no material declaration");
  assert.equal(o.complexity, "complex");
  assert.equal(o.cavities, 2);
  assert.equal(o.shop, "midwest-precision-cnc");
  assert.equal(o.region, "auto");
  const noShop = optionsFromReport(report(), []);
  assert.equal(noShop.region, "MX");
  assert.equal(noShop.shop, null);
});

test("log quantity scale runs 1 to a whole decade and round-trips", () => {
  const be = deriveBreakeven(report())!;
  assert.equal(scaleMax(be), 10000);
  assert.equal(posToQ(0, 10000), 1);
  assert.equal(posToQ(250, 10000), 10);
  assert.equal(posToQ(1000, 10000), 10000);
  assert.equal(posToQ(qToPos(100, 10000), 10000), 100);
  assert.deepEqual(decadeTicks(10000), [1, 10, 100, 1000, 10000]);
  assert.equal(nearestQty([1, 10, 100], 40), 100);
  assert.equal(nearestQty([1, 10, 100], 25), 10);
  // ce-19: the breakdown opens where the part page does (10 when priced), not at the largest or the crossover
  assert.equal(defaultQty(report()), 10);
  assert.equal(defaultQty(report({ decision: { ...report().decision!, crossover_qty: 4018.4 } })), 10);
  assert.equal(defaultQty(report({ quantities: [1, 1000, 10000] })), 1000);
});

test("the decision at a quantity: cheapest ready method, engine range when costed", () => {
  const r = report();
  const be = deriveBreakeven(r)!;
  const at1 = decisionAt(r, be, 1)!;
  assert.equal(at1.curve.process, "wire_edm");
  assert.equal(at1.exact, true);
  assert.equal(at1.lo, 60.5);
  assert.equal(at1.hi, 159.5);
  assert.equal(at1.band, 45);
  const at40 = decisionAt(r, be, 40)!;
  assert.equal(at40.exact, false);
  assert.equal(at40.curve.process, "binder_jetting");
  assert.ok(Math.abs(at40.lo! - at40.unit * 0.5) < 1e-9);
  const rows = costsAt(be, 10);
  assert.equal(rows[0].process, "binder_jetting");
  assert.equal(rows[0].tag, "Pick");
  assert.equal(rows.find((x) => x.process === "forging")?.tag, "Redesign");
  assert.equal(crossText(r), "No tooling crossover");
  assert.equal(crossText(report({ decision: { ...r.decision!, crossover_qty: 4018 } })), "Tooling pays off near 4,018");
});

test("redesign note puts the draft blocker in plain words", () => {
  const n = redesignNote(report())!;
  assert.equal(n.title, "Forging needs a design change first");
  assert.equal(n.text, "Every sidewall is under 5° draft (114,852 mesh triangles). Its cost is for a redesigned part, not a quote.");
  assert.equal(blockerSentence("12 sidewall faces (40.5% of sidewall area) below 1.0° draft"), "40.5% of the sidewall area is under 1° draft (12 mesh triangles).");
  assert.equal(blockerSentence("Part lacks rotation."), "Part lacks rotation.");
  assert.equal(redesignNote(report({ decision: { ...report().decision!, tooling_dfm_ready: true } })), null);
});

test("chart spans the curves' decades and names the redesign-only methods", () => {
  const be = deriveBreakeven(report())!;
  const c = chartModel(be, 10, "binder_jetting", 10000);
  assert.equal(c.xTicks.length, 5);
  assert.equal(c.xTicks[0].label, "1");
  assert.equal(c.xTicks[4].label, "10,000");
  assert.ok(c.yTicks.length >= 2 && c.yTicks.length <= 7);
  assert.deepEqual(c.notReadyNames, ["Forging"]);
  assert.ok(c.rec.startsWith("M56.0"));
  assert.match(c.aria, /At 10: Metal binder jetting \$15\.00\./);
});

test("findings: required fixes first, processes attached, duplicates merged", () => {
  const rows = findingRows(validation());
  assert.deepEqual(rows.map((r) => r.issue.code), ["INSUFFICIENT_DRAFT", "SETUP_ACCESS_UNVERIFIED", "CONDUCTIVITY_REQUIRED"]);
  const access = rows[1];
  assert.deepEqual(access.processes, ["cnc_3axis", "forging"]);
  assert.equal(access.localized, true);
  assert.equal(access.kind, "reach");
  assert.equal(rows[0].kind, "draft");
  assert.equal(rows[2].localized, false);
  assert.equal(rows[2].kind, "none");
  assert.equal(rows[0].title, "Sidewalls have no draft");
  assert.equal(findingTitle("WALL_UNIFORMITY_SAMPLED", 7.79, "mm"), "Thickest section 7.79 mm");
  assert.equal(findingTitle("SOMETHING_NEW", null, null, "Short engine sentence. More."), "Short engine sentence");
});

test("findings worded per method merge into one row with each method's own need", () => {
  const v = validation();
  v.process_scores.push({
    process: "injection_molding", score: 0, verdict: "fail", recommended_material: null, recommended_machine: null, estimated_cost_factor: null,
    issues: [issue("INSUFFICIENT_DRAFT", "error", [3, 4], { message: "Draft below 1° for injection_molding.", required_value: 1, measurement_unit: "deg" })],
  });
  v.process_scores[2].issues[0] = issue("INSUFFICIENT_DRAFT", "error", [3, 4], { message: "Draft below 5° for forging.", required_value: 5, measurement_unit: "deg" });
  const rows = findingRows(v);
  const draft = rows.filter((r) => r.issue.code === "INSUFFICIENT_DRAFT");
  assert.equal(draft.length, 1);
  assert.deepEqual(draft[0].processes, ["forging", "injection_molding"]);
  assert.deepEqual(draft[0].needs.map((n) => [n.process, n.issue.required_value]), [["forging", 5], ["injection_molding", 1]]);
  assert.equal(draft[0].members.length, 2);
});

test("methods matrix: fit, first blocker, cost at the nearest costed quantity", () => {
  const v = validation();
  const r = report({ routing: { archetype: "prismatic_block", recommended_process: "cnc_3axis", eval_family: "", material_hint: "", confidence: 0.6, reasoning: "", alternatives: [], drivers: {} } });
  const m = methodMatrix(v, r, 12, findingRows(v));
  assert.equal(m.qty, 10);
  assert.equal(m.costPick, "binder_jetting");
  assert.equal(m.geoPick, "cnc_3axis");
  assert.equal(m.cantAsDrawn, 1);
  assert.equal(m.rows[m.rows.length - 1].process, "forging");
  const forging = m.rows.find((x) => x.process === "forging")!;
  assert.equal(forging.first?.title, "Sidewalls have no draft");
  assert.ok(forging.first?.key);
  assert.equal(forging.cost, 1227.35);
  const mill = m.rows.find((x) => x.process === "cnc_3axis")!;
  assert.equal(mill.cost, null);
  assert.equal(mill.note, "Geometry pick · 1 finding");
  assert.equal(m.rows.find((x) => x.process === "binder_jetting")!.note, "Cost pick at 10 · 0 findings");
  assert.equal(m.foot, "Cheapest at 10 is metal binder jetting. The geometry reads as 3-axis milling. Pick on intent, not only price.");
});

test("glass box pieces: methods at a quantity, sum check, governance, rate chips", () => {
  const r = report();
  const ms = methodsAt(r, 10);
  assert.deepEqual(ms.map((m) => m.process), ["binder_jetting", "wire_edm", "forging"]);
  const e = r.estimates[0];
  assert.ok(sumCheck(e).coherent);
  assert.ok(!sumCheck({ ...e, line_items: { material: 1 } }).coherent);
  const g = governance(e.drivers);
  assert.equal(g.grounded, 1);
  assert.equal(g.total, 2);
  const chips = rateChips(r.assumptions, { stock_allowance: 1.2 });
  assert.deepEqual(chips.bound, ["Labor rate $52/h", "Margin 30%"]);
  assert.deepEqual(chips.still, ["Region, labor ×1.00"]);
  assert.equal(assumptionValue("daily_machine_hours", 8, "hr/day"), "8 h/day");
  assert.equal(assumptionValue("complexity", 0, "very_complex"), "Very complex");
});

test("Compare includes a selected intermediate order, even if only that size has its grade", () => {
  const ten = est("wire_edm", 10, 20);
  const hundred = est("wire_edm", 100, 13, { material: "SS316L" });
  const large = est("wire_edm", 1000, 8);
  const r = report({ estimates: [large, hundred, ten] });
  const t = compareByQty(r, 100);
  assert.deepEqual(t.sizes, [10, 100, 1000]);
  assert.deepEqual(t.rows.map(row => row.cells.map(c => c.unit)), [[20, null, 8], [null, 13, null]]);
  assert.equal(t.rows[0].change, -60);
  assert.equal(t.rows[1].change, null);
  for (const q of [null, 10, 99, 1000]) assert.deepEqual(compareByQty(r, q).sizes, [10, 1000]);
  assert.deepEqual(compareByQty(report({ estimates: [hundred] }), 100).sizes, [100]);
  const held = report({ estimates: [ten, { ...hundred, route_complete: false }, large] });
  assert.deepEqual(compareByQty(held, 100).sizes, [10, 1000]);
  assert.equal(breakdownChoice(methodsAt(held, 100), hundred.process, hundred.material), null);
});

test("compare tables: change across quantity, one column per rate set", () => {
  const r = report();
  const t = compareByQty(r);
  assert.equal(t.qa, 1);
  assert.equal(t.qb, 100);
  assert.equal(t.rows[0].process, "binder_jetting");
  assert.equal(changeText(t.rows[0].change).text, "−98%");
  assert.equal(changeText(null).text, "—");
  const rates = compareByRates([{ id: "base", report: r }, { id: "shop", report: null }], 10);
  assert.equal(rates[0].cells.length, 2);
  assert.equal(rates[0].cells[1].unit, null);
});

test("history preserves older records and warns when the approved terms changed", () => {
  const old = { id: "prior", filename: "clip.step", file_type: "step", label: null, make_now_process: "fdm",
    crossover_qty: null, quantities: [100], created_at: "2026-10-18T05:00:22Z", is_public: false, share_url: null, approval_status: "approved" };
  const rows = historyRows([
    { ...old, id: "new", supplier_basis_changed: true },
    { ...old, rates: { priced: 1, current: 2, out_of_date: true, text: "Rates changed" } },
    { ...old, id: "current" },
  ], "new");
  assert.deepEqual(rows.map(r => [r.id, r.tag, r.chip]), [
    ["new", "Out of date", "c-warn"], ["prior", "Out of date", "c-warn"], ["current", "Approved", "c-ok"],
  ]);
});

test("history rows and the copied summary use the engine's own numbers", () => {
  const rows = historyRows([
    { id: "a", filename: "x", file_type: "iges", label: null, make_now_process: "wire_edm", crossover_qty: null, quantities: [1, 10, 10000], created_at: "2026-10-18T05:00:22Z", is_public: false, share_url: null, approval_status: "unreviewed" },
    { id: "b", filename: "x", file_type: "iges", label: null, make_now_process: null, crossover_qty: 4018, quantities: [10, 100], created_at: "2026-10-18T05:00:22Z", is_public: true, share_url: "/s/cost/q", approval_status: "approved" },
  ], "a");
  assert.equal(rows[0].title, "Make now: Wire EDM");
  assert.equal(rows[0].sub, "1 to 10,000 · no tooling crossover · this decision");
  assert.equal(rows[1].title, "No make-now pick");
  assert.equal(rows[1].sub, "10 and 100 · tooling pays off near 4,018");
  assert.equal(rows[1].tag, "Approved");
  const [changed] = historyRows([{
    id: "c", filename: "x", file_type: "iges", label: null, make_now_process: null, crossover_qty: null,
    quantities: [100], created_at: "2026-10-18T05:00:22Z", is_public: false, share_url: null,
    approval_status: "approved", user_disposition: "supplier", supplier_basis_changed: true,
  }], null);
  assert.equal(changed.tag, "Out of date");
  assert.equal(changed.chip, "c-warn");
  assert.equal(rows[1].share, "Shared");
  const s = decisionSummary(report(), validation(), 10).split("\n");
  assert.equal(s[0], "ScaleCAD — bored-block-mm.iges");
  assert.equal(s[1], "Make by metal binder jetting / SS316L at quantity 10");
  assert.equal(s[2], "  qty 1: wire EDM — $110.00/unit, 7.7-14.3 days");
  assert.ok(s.includes("The lowest-cost no-tooling route varies by quantity. No tooling crossover is identified."));
  assert.equal(s[s.length - 1], "DFM · Metal binder jetting: issues to check");
  assert.match(decisionSummary(report(), null, 40), /Approximate at this quantity/);
});

test("small words", () => {
  assert.equal(qtyListText([5000, 50]), "50 and 5,000");
  assert.equal(qtyListText([1, 10, 10000]), "1 to 10,000");
  assert.equal(qtyListText([10]), "10");
  assert.equal(shortSource("Shop accounting export 2026-Q2 (loaded rates + negotiated resin lots)"), "Shop accounting export 2026-Q2");
  assert.equal(environmentLabel({ medium: "sour gas (H2S)", sour_service: true }), "Sour gas");
  assert.equal(environmentLabel({ corrosive: true }), "Corrosive service");
  assert.equal(environmentLabel(null), null);
  assert.equal(scenarioLabel(null, {}), "Engine");
  assert.equal(scenarioLabel("Midwest Precision CNC", { labor_rate: 40 }), "Midwest Precision CNC · labor_rate 40");
});

test("a tiny cycle time reads in seconds or minutes, never 0 h", () => {
  assert.equal(driverValue({ value: 0.00001, unit: "hr" }), "0.036 s");
  assert.equal(driverValue({ value: 0.004, unit: "hr" }), "14 s");
  // ce-04: the whole tool is once for the order, never one of the per-part dollars.
  assert.equal(driverValue({ value: 5250, unit: "$/tool" }), "$5,250.00 once");
  assert.equal(driverValue({ value: 0.009, unit: "hr" }), "32 s");
  assert.equal(driverValue({ value: 0.0095, unit: "hr" }), "34 s");
  assert.equal(driverValue({ value: 1.25, unit: "hr" }), "1.25 h");
});

test("the Summary's 3D uses the part's kept preview, like the part page, and asks for the file only without one", () => {
  const base = { hasFile: false, part: "abc", kept: true as boolean | null | undefined, hasKeptMesh: true, keptError: null as string | null, filename: "bracket.step" };
  assert.deepEqual(threeSource(base), { kind: "kept" }, "kept with the part: no file needed");
  assert.deepEqual(threeSource({ ...base, hasFile: true }), { kind: "file" });
  assert.deepEqual(threeSource({ ...base, kept: undefined, hasKeptMesh: false }), { kind: "loading" });
  assert.deepEqual(threeSource({ ...base, kept: false, hasKeptMesh: false }), {
    kind: "needs-file",
    text: "bracket.step isn’t in this browser, and its file wasn’t kept with the part. Choose it again to turn the part and see findings on it.",
  });
  assert.deepEqual(threeSource({ ...base, hasKeptMesh: false, keptError: "The 3D view of the kept file couldn't reach the server." }), {
    kind: "kept-error",
    text: "The 3D view of the kept file couldn't reach the server.",
  });
  assert.equal(threeSource({ ...base, kept: null, hasKeptMesh: false, filename: null }).kind, "needs-file");
  assert.deepEqual(threeSource({ ...base, hasKeptMesh: false, keptError: "Service unavailable" }), { kind: "kept-error", text: "Service unavailable." }, "a sentence either way");
  assert.deepEqual(threeSource({ ...base, kept: false, hasKeptMesh: true }), { kind: "kept" }, "this browser's own copy counts too");
});

test("ce-16: a line priced at the org's published rates reads \"Your rates v1\", never Typical", () => {
  // Priyanka's pocket block after publishing v1 ($58/h): labor 0.5 h x $58 = $29.00
  const labor = { name: "labor_cost", value: 29, unit: "$", provenance: "SHOP" as const, source: "post-process 0.5 hr x $58/hr; $58/h labor rate from your rates v1", error_band_pct: 20, rate_card: 1 };
  const machine = { name: "machine_cost", value: 15.69, unit: "$", provenance: "DEFAULT" as const, source: "0.2092 h x $75/hr", error_band_pct: 30 };
  assert.equal(provOf(labor.provenance, labor.rate_card).label, "Your rates v1");
  assert.equal(provOf(labor.provenance, labor.rate_card).kind, "yours");
  assert.equal(provOf(machine.provenance).label, "Typical");
  // a shop profile's value (no card version) is still "Shop"
  assert.equal(provOf("SHOP").label, "Shop");
  const g = governance([labor, machine]);
  assert.equal(g.grounded, 1);
  const chips = rateChips([{ name: "labor_rate", value: 58, unit: "$/hr", provenance: "SHOP", source: "x", rate_card: 1 }], {});
  assert.equal(chips.card.length, 1);
  assert.equal(chips.bound.length, 0);
});

test("sum check: her pocket block's lines foot to the cent with a Rounding line (ce-01)", () => {
  // 3-axis at 100 from her CSV: 0.70 + 17.50 + 15.69 + 0.52 + 1.23 + 0.78 + 0.26 = 36.68 against $36.69.
  const e = {
    ...report().estimates[0],
    unit_cost_usd: 36.69,
    line_items: { nre: 0.7, labor: 17.5, machine: 15.6934, material: 0.5222, inspection: 1.225, consumables: 0.7847, amortized_fixed: 0.2625 },
  };
  const rows = lineRows(e);
  assert.deepEqual(rows.map((r) => r.v), [0.7, 17.5, 15.69, 0.52, 1.23, 0.78, 0.26, 0.01]);
  assert.equal(rows[rows.length - 1].label, "Rounding");
  assert.equal(rows.find((r) => r.key === "amortized_fixed")!.label, "Setup");
  const sc = sumCheck(e);
  assert.ok(sc.coherent);
  assert.equal(sc.sum.toFixed(2), "36.69");
  assert.equal(sc.note, "We round each line to the nearest cent. Left unrounded they add to $36.6878, which is $36.69.");
  // 5-axis at 100: the lines read $50.16 against $50.15, so Rounding is −$0.01.
  const five = { ...e, unit_cost_usd: 50.15, line_items: { nre: 1.05, labor: 17.5, machine: 26.9374, material: 0.9574, inspection: 2.0125, consumables: 1.3469, amortized_fixed: 0.35 } };
  assert.equal(lineRows(five).at(-1)!.v, -0.01);
  assert.ok(sumCheck(five).coherent);
  // The stepped shaft at 100: three lines round up, $23.84 against $23.82.
  const shaft = { ...e, unit_cost_usd: 23.82, line_items: { nre: 0.35, labor: 10.5, machine: 9.73, material: 1.5665, inspection: 1.015, consumables: 0.4865, amortized_fixed: 0.175 } };
  assert.equal(lineRows(shaft).at(-1)!.v, -0.02);
  // At 1,000 the lines already foot: no Rounding line.
  const k = { ...e, unit_cost_usd: 25.32, line_items: { nre: 0.07, labor: 12.332, machine: 11.0589, material: 0.5222, inspection: 0.7574, consumables: 0.5529, amortized_fixed: 0.0262 } };
  assert.ok(!lineRows(k).some((r) => r.rounding));
  // A $5 gap is not rounding: never a ✓.
  const off = { ...e, unit_cost_usd: 41.69 };
  assert.ok(!sumCheck(off).coherent);
  assert.ok(!lineRows(off).some((r) => r.rounding));
});

test("ce-17: overhead and margin are typed as percents; 15 never becomes 1,500%", async () => {
  const { assumptionDraft, assumptionEdit } = await import("./derive.ts");
  assert.equal(assumptionDraft("overhead", 0.15), "15");
  assert.equal(assumptionDraft("labor_rate", 58), "58");
  assert.deepEqual(assumptionEdit("overhead", "15"), { value: 0.15, shown: "15%" });
  assert.deepEqual(assumptionEdit("overhead", "15%"), { value: 0.15, shown: "15%" });
  assert.deepEqual(assumptionEdit("margin", "10"), { value: 0.1, shown: "10%" });
  assert.match((assumptionEdit("overhead", "1500") as { err: string }).err, /from 0 to 300/);
  assert.match((assumptionEdit("utilization", "0") as { err: string }).err, /from 1 to 100/);
  assert.deepEqual(assumptionEdit("labor_rate", "58"), { value: 58, shown: "58" });
  // what reaches the engine is the fraction it reads: 0.15, which gave her $56.99 (not 15 -> $786.17)
  assert.equal((assumptionEdit("overhead", "15") as { value: number }).value, 0.15);
});

test("ce-20: a change at the edge of 100% keeps a decimal", () => {
  // forging $30,123.93 at 1 -> $21.94 at 10,000: -99.93%
  const pct = ((21.94 - 30123.93) / 30123.93) * 100;
  assert.equal(changeText(pct).text, "−99.9%");
  assert.equal(changeText(-42.4).text, "−42%");
  assert.equal(changeText(-100).text, "−100%");
  assert.equal(changeText(-99.97).text, "−99.97%");
  assert.equal(changeText(12).text, "+12%");
});

test("a record priced before tooling was its own line names its folded setup line (ce-04)", () => {
  const e = { ...report().estimates[0], unit_cost_usd: 78.23,
    line_items: { labor: 21.0, machine: 3.5229, material: 0.8557, amortized_fixed: 52.85 },
    drivers: [{ name: "tooling_cost", value: 5250, unit: "$", provenance: "DEFAULT", source: "pattern", error_band_pct: 55 }] };
  assert.equal(lineRows(e as never).find((r) => r.key === "amortized_fixed")!.label, "Setup and tooling, spread");
  const now = { ...e, line_items: { labor: 21.0, machine: 3.5229, material: 0.8557, amortized_fixed: 0.35, tooling: 52.5 } };
  assert.equal(lineRows(now as never).find((r) => r.key === "amortized_fixed")!.label, "Setup");
});

test("ce-17: history identifies a what-if and the current price", async () => {
  const { historyRows, whatIfOf } = await import("./derive.ts");
  const base = { id: "01BASE", filename: "pocket-block.step", file_type: "step", label: null, make_now_process: "cnc_3axis", crossover_qty: null, quantities: [100], created_at: "2026-10-22T16:21:00Z", is_public: false, share_url: null, approval_status: "unreviewed" };
  const wi = { ...base, id: "01WHATIF", created_at: "2026-10-22T16:25:00Z", what_if: "What if: overhead 15%" };
  assert.equal(whatIfOf({ what_if: { label: "What if: labor $58/h" } }), "What if: labor $58/h");
  assert.equal(whatIfOf({}), null);
  const rows = historyRows([wi, base] as never, "01BASE");
  assert.equal(rows[0].title, "What if: overhead 15%");
  assert.equal(rows[1].title, "Make now: 3-axis milling");
});

test("Lines keeps two grades of a process separate, including a saved choice outside the lowest price", () => {
  const r = report();
  const pp = { ...r.estimates[0], process: "cnc_3axis", quantity: 10, material: "PP", unit_cost_usd: 15 };
  const pa = { ...pp, material: "PA12 · فيلم & 複合材", unit_cost_usd: 17 };
  r.estimates = [pa, pp, { ...pa, quantity: 100, unit_cost_usd: 6 }];
  const choices = methodsAt(r, 10);
  assert.deepEqual(choices.map(({ material, unit }) => [material, unit]), [["PP", 15], [pa.material, 17]]);
  assert.equal(breakdownChoice(choices, pp.process, pa.material)?.estimate, pa);
  assert.equal(breakdownChoice(choices, pp.process, null)?.estimate, pp);
  assert.equal(breakdownChoice(choices, null, null)?.estimate, pp);
  assert.equal(breakdownChoice(choices, "fdm", pa.material), null);
  assert.equal(breakdownChoice(choices, pp.process, "Aluminum"), null);
  assert.equal(breakdownChoice(methodsAt(r, 100), pp.process, pp.material), null);
  assert.equal(methodsAt(r, 100).length, 1);
  assert.equal(methodsAt(r, 9).length, 0);
  r.estimates.push({ ...pp, unit_cost_usd: 13 });
  assert.deepEqual(methodsAt(r, 10).map(m => m.material), [pa.material]);
  r.estimates.push({ ...pa });
  assert.deepEqual(costedQtys(r), [100]);
});

test("Back restores the material and order whose price was ready to copy", () => {
  const reportPA = report({
    quantities: [10, 100, 1000],
    estimates: [
      est("cnc_3axis", 10, 20, { material: "PA12" }),
      est("cnc_3axis", 100, 10, { material: "PA12" }),
      est("cnc_3axis", 1000, 8, { material: "PA12" }),
      est("cnc_3axis", 10, 15, { material: "PP" }),
    ],
  });
  const read = (path: string) => {
    const params = new URL(path, "https://example.test").searchParams;
    return decisionSummary(reportPA, null, displayQty(reportPA, params.get("q")), selectedGrade(params));
  };
  const first = wbHref("history", "a", { decision: "saved", proc: "cnc_3axis", material: "PA12", q: 100 });
  const second = wbHref("compare", "a", { decision: "saved", proc: "cnc_3axis", material: "PP", q: 10 });
  for (const [path, expected] of [[first, "PA12 at quantity 100 · $10.00"], [second, "PP at quantity 10 · $15.00"],
    [first, "PA12 at quantity 100 · $10.00"], [second, "PP at quantity 10 · $15.00"]]) {
    assert(read(path).includes(expected));
  }
});

test("missing or invalid quantities default to the opening size", () => {
  const r = report();
  for (const bad of [null, "", "Infinity", "-5", "0.2", "12.5", "NaN"]) {
    assert.equal(displayQty(r, bad), defaultQty(r));
  }
});

test("Summary and Compare keep measured endpoints without mirroring the longer side", () => {
  for (const validated of [true, false]) {
    const c = { low_usd: 9, high_usd: 14, point_usd: 10, level: 0.8, method: "measured-residual" as const,
      validated, n_samples: 8, half_width_pct: 40, basis: "", label: "" };
    const e = est("cnc_3axis", 100, 10, { material: "PA12", confidence: c });
    const r = report({ quantities: [100, 1000], estimates: [e, { ...e, quantity: 1000 }] });
    const be = deriveBreakeven(r)!;
    const at = decisionAt(r, be, 100, e)!;
    assert.deepEqual([at.lo, at.hi, at.band], [9, 14, null]);
    assert.equal(at.basis, validated ? "Based on 8 real cost records" : "Based on synthetic data");
    const middle = decisionAt(r, be, 200, e)!;
    assert.deepEqual([middle.lo, middle.hi, middle.band], [null, null, null]);
    assert.equal(compareByQty(r, 100).rows[0].cells[0].range, "$9.00–$14.00");
    assert.equal(rangePosition(9, 14, 10), "20%");
    assert.equal(rangePosition(9, 14, 8), null);
    assert.equal(rangePosition(9, 9, 9), null);
  }
});

test("invalid endpoints cannot fall back to a different assumed range", () => {
  const r = report();
  const row = r.estimates.find(e => e.confidence)!;
  row.confidence!.high_usd = NaN;
  const at = decisionAt(r, deriveBreakeven(r)!, row.quantity, row)!;
  assert.deepEqual([at.lo, at.hi, at.band], [null, null, null]);
  assert.equal(compactRange(row), null);
});

test("a link names an exact quantity even before material links existed", () => {
  const qs = [10, 100, 1000];
  assert.equal(breakdownQuantity(qs, null, 75), 100);
  assert.equal(breakdownQuantity(qs, "10", 75), 10);
  assert.equal(breakdownQuantity(qs, "1000", null), 1000);
  for (const unavailable of ["9", "0", "", "-1", "10.1", "NaN", "1e2", "0x64"]) {
    assert.equal(breakdownQuantity(qs, unavailable, 10), null, unavailable);
  }
  assert.equal(breakdownQuantity([], null, null), null);
});

test("Summary, chart, and Compare use the same material, order size and range", () => {
  const first = est("cnc_3axis", 10, 16, { material: "PA12" });
  const cheap = est("cnc_3axis", 100, 8, { material: "PP", confidence: { low_usd: 7, high_usd: 9 } as CostEstimate["confidence"] });
  const dear = est("cnc_3axis", 100, 13, { material: "PA12", confidence: { low_usd: 12, high_usd: 14 } as CostEstimate["confidence"] });
  for (const estimates of [[first, cheap, dear], [dear, first, cheap], [cheap, dear, first]]) {
    const r = report({ quantities: [10, 100], estimates });
    const be = deriveBreakeven(r)!;
    const small = decisionAt(r, be, 10)!;
    assert.equal(small.estimate, first);
    assert.equal(small.unit, 16);
    const at = decisionAt(r, be, 100)!;
    assert.equal(at.exact, true);
    assert.equal(at.estimate, cheap);
    assert.equal(at.curve.material, "PP");
    assert.deepEqual([at.unit, at.lo, at.hi], [8, 7, 9]);
    assert.match(chartModel(be, 100, at.curve.process, 1000).aria, /PP.*\$8\.00/);
    const t = compareByQty(r);
    assert.deepEqual(t.rows.map(m => [m.material, ...m.cells.map(c => c.unit), m.change]), [
      ["PP", null, 8, null], ["PA12", 16, 13, -18.75],
    ]);
    const shop = report({ estimates: [est("cnc_3axis", 100, 11, { material: "PA12" })] });
    assert.deepEqual(compareByRates([{ id: "base", report: r }, { id: "shop", report: shop }], 100)
      .map(m => [m.material, ...m.cells.map(c => c.unit)]), [["PP", 8, null], ["PA12", 13, 11]]);
  }
});

test("a held, ambiguous or absent grade at a checked size cannot borrow another order’s price", () => {
  const ten = est("wire_edm", 10, 17);
  const hundred = est("wire_edm", 100, 9);
  const unfinished = { ...ten, finish_machining_excluded: { per_part_usd: 4, once_usd: 100, source: "Upper bound" } };
  for (const rows of [[unfinished], [ten, { ...ten, unit_cost_usd: 19 }], [{ ...ten, material: "SS316L" }]]) {
    const r = report({ estimates: [...rows, hundred] });
    assert.equal(estimateFor(r, "wire_edm", 10, hundred.material), null);
    assert.equal(estimateFor(r, "wire_edm", 100, hundred.material), hundred);
  }
  const r = report({ estimates: [unfinished, hundred] });
  assert.equal(estimateFor(r, "wire_edm", 10), null);
  assert.equal(estimateFor(report({ estimates: [ten, hundred] }), "wire_edm", 12), ten);
});

test("Summary cannot interpolate a duplicate or a missing grade into an order we checked", () => {
  const a = est("cnc_3axis", 10, 8, { material: "PP" });
  const b = est("cnc_3axis", 100, 5, { material: "PP" });
  const other = est("cnc_3axis", 100, 13, { material: "PA12" });
  for (const estimates of [[a, other], [a, b, { ...b }, other], [a, { ...b, dfm_ready: false }, other]]) {
    const r = report({ quantities: [10,100], estimates });
    const at = decisionAt(r, deriveBreakeven(r)!, 100)!;
    assert.equal(at.estimate, other);
    assert.equal(at.unit, 13);
  }
  const r = report({ quantities: [10,100], estimates: [a, b, { ...b }] });
  assert.equal(decisionAt(r, deriveBreakeven(r)!, 100), null);
});

test("an explicitly opened grade stays selected even when another grade is cheaper", () => {
  const selected = est("cnc_3axis", 100, 13, { material: "PA12" });
  const r = report({ estimates: [est("cnc_3axis", 100, 8, { material: "PP" }), selected] });
  const be = deriveBreakeven(r)!;
  assert.equal(decisionAt(r, be, 100)?.unit, 8);
  assert.equal(decisionAt(r, be, 100, selected)?.estimate, selected);
  assert.equal(decisionAt(r, be, 100, { ...selected, material: "missing" }), null);
  assert.match(chartModel(be, 100, selected.process, 1000, 880, selected.material).aria, /PA12.*\$13\.00/);
  assert.match(decisionSummary(r, null, 100, selected), /Selected .*PA12.*100.*\$13\.00/);
  assert.doesNotMatch(decisionSummary(r, null, 100, selected), /\$8\.00|Make by/);
});

test("the copied summary names the job shop separately from the machine behind the cost lines", () => {
  const cost = report();
  const route = cost.decision!.recommendation["10"];
  cost.decision!.recommendation["10"] = { ...route, unit_cost_usd: 12.32, same_process_outside: true, in_house: false,
    lead_low_days: 4, lead_high_days: 7 };
  const summary = decisionSummary(cost, null, 10);
  assert.match(summary, /job shop.*\$12\.32\/unit, 4-7 days/i);
  assert.doesNotMatch(summary, /qty 10: .*\$15\.00/);
  const owned = decisionSummary(cost, null, 10, route);
  assert.match(owned, /in-house.*\$15\.00 each/i);
  assert.doesNotMatch(owned, /\$12\.32/);
  const at = decisionAt(cost, deriveBreakeven(cost)!, 10);
  assert.equal(at?.unit, 15);
  assert.equal(at?.jobShop?.unit_cost_usd, 12.32);
});
