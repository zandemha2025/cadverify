import test from "node:test";
import assert from "node:assert/strict";
import type { CostConfidence, CostEstimate, CostReport, ValidationResult } from "@/lib/api";
import { sourceSummary } from "./model.ts";
import { estimateRange, sureOf, type SureInput } from "./sure.ts";

function est(process: string, quantity: number, unit: number, extra: Partial<CostEstimate> = {}): CostEstimate {
  return {
    process,
    material: "PP",
    quantity,
    unit_cost_usd: unit,
    fixed_cost_usd: 0,
    variable_cost_usd: unit,
    est_error_band_pct: 50,
    confidence: { low_usd: unit * 0.5, high_usd: unit * 1.5, point_usd: unit, level: 0.8, method: "assumption-band", validated: false, n_samples: 0, half_width_pct: 50, basis: "", label: "" },
    dfm_ready: true,
    dfm_verdict: "pass",
    dfm_score: 0.9,
    dfm_blockers: [],
    line_items: {},
    drivers: [
      { name: "labor_cost", value: unit * 0.55, unit: "$", provenance: "DEFAULT", source: "0.5 hr × $35/hr", error_band_pct: 20 },
      { name: "machine_cost", value: unit * 0.3, unit: "$", provenance: "USER", source: "0.02 hr × $85/hr", error_band_pct: 50 },
      { name: "material_cost", value: unit * 0.15, unit: "$", provenance: "MEASURED", source: "3 cm³", error_band_pct: 5 },
    ],
    lead_time: { low_days: 5, high_days: 9, mid_days: 7, components: {}, capacity: {} },
    ...extra,
  };
}

function input(over: Partial<SureInput> = {}, costExtra: Partial<CostEstimate> = {}): SureInput {
  const validation: ValidationResult = {
    filename: "block.iges",
    file_type: "iges",
    overall_verdict: "pass",
    best_process: "mjf",
    analysis_time_ms: 1000,
    geometry: { vertices: 10, faces: 100, volume_mm3: 2720, surface_area_mm2: 1432, bounding_box_mm: [20, 15, 10], is_watertight: true, is_manifold: true, center_of_mass: [0, 0, 0], units: "mm" },
    segments: [],
    universal_issues: [],
    process_scores: [{ process: "mjf", score: 0.9, verdict: "pass", recommended_material: "PP", recommended_machine: null, estimated_cost_factor: null, issues: [] }],
    priority_fixes: [],
  };
  const cost: CostReport = {
    filename: "block.iges",
    status: "OK",
    reason: null,
    geometry: { volume_cm3: 2.72, surface_area_cm2: 14.32, bbox_mm: [20, 15, 10], watertight: true, face_count: 100 },
    material_class: "polymer",
    quantities: [10],
    estimates: [est("mjf", 10, 7.5, costExtra)],
    engine_feasibility: [],
    notes: [],
    assumptions: [{ name: "material_class", value: 0, unit: "polymer", provenance: "DEFAULT", source: "fixture" }],
    decision: null,
  };
  return { validation, cost, machines: [], env: null, q: 10, estimate: cost.estimates[0], ...over };
}

test("Cost separates file geometry from the assumptions behind the price", () => {
  const s = sureOf("cost", input())!;
  assert.equal(s.line, "Shape from your file · Your inputs and typical costs · Assumed range $3.75–$11.25");
  assert.match(s.items.find((x) => x.k === "Range")!.v, /assumptions/i);
  assert.match(s.items.find((x) => x.k === "Biggest line")!.v, /55% of the price/);
  assert.deepEqual(s.next, { text: "Add your rates", to: "rates" }, "the biggest line is typical, so your rates would help most");
});

test("Cost keeps the measured shape visible with six default drivers, including on a saved record", () => {
  const drivers = ["material_cost", "parts_per_build", "machine_cost", "cycle_time", "labor_cost", "setup_cost"]
    .map((name) => ({ name, value: 1, unit: "$", provenance: "DEFAULT" as const, source: name, error_band_pct: 16 }));
  for (const over of [{}, { validation: null }]) {
    const s = sureOf("cost", input(over, { drivers }))!;
    assert.equal(s.line, "Shape from your file · Typical cost assumptions · Assumed range $3.75–$11.25");
    assert.match(s.items.find((x) => x.k === "Shape")!.v, /20 × 15 × 10 mm/);
    assert.doesNotMatch(JSON.stringify(s), /0 of 6|no cost input/);
  }
});

test("Cost uses actual endpoints for an asymmetric range and identifies real cost records and synthetic inputs", () => {
  const confidence: CostConfidence = { low_usd: 6, high_usd: 10, point_usd: 7.5, level: 0.8, method: "measured-residual", validated: true, n_samples: 8, half_width_pct: 33, basis: "", label: "" };
  const s = sureOf("cost", input({}, { confidence }))!;
  assert.match(s.line, /\$6\.00–\$10\.00 · Based on 8 real cost records$/);
  assert.doesNotMatch(JSON.stringify(s), /±/);
  const standIn = sureOf("cost", input({}, { confidence: { ...confidence, validated: false } }))!;
  assert.match(standIn.line, /synthetic/i);
  assert.doesNotMatch(standIn.line, /real cost records|±/);
});

test("Older reports keep their stated assumption band without inventing sources or prices", () => {
  const e = est("mjf", 10, 7.5, { confidence: undefined, drivers: [] });
  assert.equal(sourceSummary(e), "Cost sources unavailable");
  assert.equal(estimateRange(e)?.range, "±50%");
  assert.equal(estimateRange(e)?.basis, "Assumed range");
  assert.equal(estimateRange({ ...e, est_error_band_pct: 0 }), null);
  assert.equal(estimateRange({ ...e, route_complete: false }), null);
});

test("Process: shape from the file, typical rules, default material, no conditions", () => {
  const s = sureOf("make", input())!;
  assert.equal(s.line, "Shape from your file · typical design rules · default material");
  assert.deepEqual(s.items.map((x) => x.kind), ["file", "typ", "typ", "typ"]);
  assert.deepEqual(s.next, { text: "Set where it’s used", to: "conditions" });
  const hot = sureOf("make", input({ env: { max_temp_c: 120 } as never }))!;
  assert.equal(hot.items.find((x) => x.k === "Conditions")!.kind, "yours");
  assert.equal(hot.next, null);
});

test("the Process and Specs explanations label the source, even for explicit plastic", () => {
  const base = input();
  for (const [material, provenance, kind, description] of [
    ["polymer", "USER", "yours", "your material"],
    ["polymer", "CAD", "file", "material from CAD"],
    ["steel", "CAD", "file", "material from CAD"],
    ["aluminum", "DEFAULT", "typ", "inferred material"],
  ] as const) {
    const cost = {
      ...base.cost!, material_class: material,
      assumptions: [{ name: "material_class", value: 0, unit: material, provenance, source: "fixture" }],
      material_inference: provenance === "DEFAULT" ? { material_class: material, badge: "Inferred", reason: "sheet" } : undefined,
    };
    const process = sureOf("make", { ...base, cost })!;
    assert.ok(process.line.endsWith(description), process.line);
    assert.equal(sureOf("use", { ...base, cost })!.items.find((x) => x.k === "Material")!.kind, kind);
  }
  const failed = sureOf("make", { ...base, cost: null, materialClass: "polymer" })!;
  assert.match(failed.line, /your material/);
  const legacy = sureOf("make", { ...base, cost: { ...base.cost!, assumptions: [] } })!;
  assert.match(legacy.line, /material source unknown/);
});

test("In-house with no machines says nothing is checked, and where to add one", () => {
  const s = sureOf("shop", input())!;
  assert.equal(s.line, "No machines yet · nothing checked in-house");
  assert.deepEqual(s.next, { text: "Add a machine", to: "machines" });
});

test("Nothing to say before anything is measured or priced", () => {
  assert.equal(sureOf("make", input({ validation: null, cost: null })), null);
  assert.equal(sureOf("cost", input({ cost: null })), null);
});

test("Cost and Decision use the selected material even when another material is cheaper for the same process", () => {
  const i = input();
  const estimate = { ...i.estimate!, material: "PA12", unit_cost_usd: 20, confidence: { ...i.estimate!.confidence!, point_usd: 20, low_usd: 9, high_usd: 31 } };
  const cost = { ...i.cost!, estimates: [...i.cost!.estimates, estimate] };
  const shown = { ...i, estimate, cost };
  assert.match(sureOf("cost", shown)!.line, /\$9\.00–\$31\.00/);
  assert.match(sureOf("decide", shown)!.line, /^Selected · Nylon powder printing \(MJF\) · PA12 · \$20\.00 each at 10 · .*\$9\.00–\$31\.00/);
});

test("Decision distinguishes two CNC choices with the same material and quantity", () => {
  for (const axes of [3, 5]) {
    const i = input({}, { process: `cnc_${axes}axis`, material: "6061-T6 Aluminum" });
    assert.ok(sureOf("decide", i)!.line.startsWith(`Selected · ${axes}-axis milling (CNC) · 6061-T6 Aluminum · $7.50 each at 10 · `));
  }
});

test("Cost and Decision never borrow another row's confidence for a supplier, missing, failed or unfinished price", () => {
  const i = input();
  for (const lens of ["cost", "decide"] as const) {
    for (const estimate of [
      undefined, null,
      { ...i.estimate!, quantity: 20 },
      { ...i.estimate!, missing_operations: ["setup"] },
      { ...i.estimate!, route_complete: false },
      { ...i.estimate!, spec_excluded: true },
    ]) {
      assert.equal(sureOf(lens, { ...i, estimate }), null);
    }
    assert.equal(sureOf(lens, { ...i, costError: "Prices failed" }), null);
  }
  assert.ok(sureOf("make", { ...i, costError: "Prices failed" }));
});

test("A saved price without dimensions still opens without claiming a measured shape", () => {
  const saved = input({ validation: null });
  const machine = { name: "Mill" } as SureInput["machines"][number];
  for (const geometry of [undefined, null, {}]) {
    const cost = { ...saved.cost!, geometry } as CostReport;
    const partial = { ...saved, cost, machines: [machine] };
    for (const lens of ["make", "cost", "decide", "shop", "use"] as const) {
      const evidence = sureOf(lens, partial)!;
      assert.doesNotMatch(evidence.line, /shape from your file|part size from your file/i);
      assert.equal(evidence.items.some((item) => item.k === "Shape"), false);
    }
    const restored = sureOf("make", { ...partial, validation: input().validation })!;
    assert.match(restored.line, /Shape from your file/);
    assert.match(restored.items.find((item) => item.k === "Shape")!.v, /20 × 15 × 10/);
  }
});
