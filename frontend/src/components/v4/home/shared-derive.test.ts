/** Shared link derivations: hidden shop inputs stay hidden; ways and figures from the payload. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { assumptionName, assumptionSource, assumptionValue, checkFacts, checkWays, crossoverLine, listQty, pickRange, priceFigs, wayRows, type SharedCostLite } from "./shared-derive.ts";

const HIDDEN = "Set by the sharer's shop. Not shown on shared links.";

test("assumptions: hidden values render as Hidden; units read plainly", () => {
  assert.equal(assumptionValue({ name: "machine_rate", value: null, unit: "$/hr", provenance: "SHOP", source: HIDDEN }), "Hidden");
  assert.equal(assumptionValue({ name: "labor_rate", value: 35, unit: "$/hr", provenance: "DEFAULT", source: "x" }), "$35/h");
  assert.equal(assumptionValue({ name: "margin", value: 0, unit: "frac", provenance: "DEFAULT", source: "x" }), "none added");
  assert.equal(assumptionValue({ name: "perishable_frac", value: 0.05, unit: "frac", provenance: "DEFAULT", source: "x" }), "5%");
  assert.equal(assumptionValue({ name: "stock_allowance", value: 1.1, unit: "×", provenance: "DEFAULT", source: "x" }), "×1.1");
  assert.equal(assumptionValue({ name: "material_class", value: 0, unit: "aluminum", provenance: "USER", source: "x" }), "aluminum");
  assert.equal(assumptionName("labor_rate"), "Labor");
  assert.equal(assumptionName("some_new_input"), "Some new input");
  assert.deepEqual(assumptionSource({ name: "a", value: 1, unit: "", provenance: "USER", source: "" }), { kind: "yours", label: "Sharer's" });
  assert.equal(assumptionSource({ name: "a", value: 1, unit: "", provenance: "DEFAULT", source: "" }).label, "Typical");
});

const COST: SharedCostLite = {
  filename: "disk.step",
  label: null,
  created_at: "2026-10-18T04:16:00Z",
  quantities: [10, 100],
  geometry: { bbox_mm: [220, 220, 8], volume_cm3: 304.1 },
  material_class: "aluminum",
  estimates: [
    { process: "cnc_3axis", material: "6061-T6 Aluminum", quantity: 10, unit_cost_usd: 118.74, dfm_ready: true, lead_time: { low_days: 7, high_days: 13 }, confidence: { low_usd: 59.37, high_usd: 178.11, half_width_pct: 50, validated: false } },
    { process: "sand_casting", material: "A356 Aluminum", quantity: 10, unit_cost_usd: 1083.86, dfm_ready: false, dfm_blockers: ["5460 sidewall faces (100.0% of sidewall area) below 3.0° draft for sand_casting."], lead_time: { low_days: 19.6, high_days: 36.4 } },
    { process: "cnc_3axis", material: "6061-T6 Aluminum", quantity: 100, unit_cost_usd: 108.5, dfm_ready: true },
  ],
  decision: { recommendation: { "10": { process: "cnc_3axis", material: "6061-T6 Aluminum", unit_cost_usd: 118.74 }, "100": { process: "cnc_3axis", material: "6061-T6 Aluminum", unit_cost_usd: 108.5 } }, crossover_qty: 146, tooling_process: "sand_casting", tooling_dfm_ready: false },
  assumptions: [],
};

test("shared job shop prices never copy in-house ranges or lead time, even for a price tie", () => {
  const mill = COST.estimates[0];
  for (const usd of [19.73, mill.unit_cost_usd]) {
    const pick = { process: mill.process, material: mill.material, same_process_outside: true,
      unit_cost_usd: usd, lead_low_days: 14, lead_high_days: 18 };
    const d = { ...COST, quantities: [10], decision: { recommendation: { "10": pick } }, estimates: [mill] };
    assert.equal(pickRange(d, 10), null);
    assert.match(priceFigs(d)[0].s, /job shop/i);
    const rows = wayRows(d, 10);
    assert.equal(rows.length, 1);
    assert.match(rows[0].name, /job shop/i);
    assert.equal(rows[0].price, "$" + usd.toFixed(2));
    assert.equal(rows[0].note, "14–18 days");
    const held = { ...d, estimates: [{ ...mill, spec_excluded: true }] };
    assert.deepEqual(priceFigs(held), []);
    assert.deepEqual(wayRows(held, 10), []);
  }
});

test("prices, ways, range and crossover come from the payload", () => {
  assert.deepEqual(priceFigs(COST), [
    { k: "At 10", v: "$118.74", s: "3-axis milling" },
    { k: "At 100", v: "$108.50", s: "3-axis milling" },
  ]);
  assert.equal(listQty(COST), 10);
  const w = wayRows(COST, 10);
  assert.equal(w.length, 2);
  assert.equal(w[0].name, "3-axis milling · 6061-T6 Aluminum");
  assert.equal(w[0].note, "7–13 days");
  assert.equal(w[1].note, "Only after a design change: 5460 sidewall faces below 3.0° draft · 20–36 days");
  assert.equal(pickRange(COST, 10), "3-axis milling · 6061-T6 Aluminum at 10: $59.37–$178.11 (±50% · No verified job data)");
  assert.equal(crossoverLine(COST), "Sand casting costs less from about 146 parts, after a design change");
});

test("a shared summary cannot restore a withheld route or confidence range", () => {
  const blocked = {
    ...COST,
    estimates: COST.estimates.map((e) => e.quantity === 10 ? { ...e, route_complete: false } : e),
  };
  assert.deepEqual(priceFigs(blocked).map((p) => p.v), ["$108.50"]);
  assert.deepEqual(wayRows(blocked, 10), []);
  assert.equal(pickRange(blocked, 10), null);
  assert.equal(crossoverLine(blocked), null);
});

test("a shared range names the chosen material and distinguishes synthetic data", () => {
  const confidence = { low_usd: 9, high_usd: 14, point_usd: 10, half_width_pct: 40, method: "measured-residual", validated: false, n_samples: 8 };
  const chosen = { ...COST.estimates[0], unit_cost_usd: 10, confidence };
  const decision = { recommendation: { "10": chosen } };
  const report = { ...COST, decision, estimates: [{ ...COST.estimates[0], material: "7075" }, chosen] };
  assert.equal(pickRange(report, 10), "3-axis milling · 6061-T6 Aluminum at 10: $9.00–$14.00 (Based on synthetic data)");
  assert.equal(pickRange({ ...report, estimates: [{ ...chosen, unit_cost_usd: 15 }] }, 10), null);
  assert.equal(pickRange({ ...report, estimates: [chosen, chosen] }, 10), null);
  assert.equal(pickRange({ ...report, estimates: [{ ...chosen, confidence: { ...confidence, low_usd: -1 } }] }, 10), null);
});

test("a requested supplier lot cannot borrow another quantity's prices", () => {
  const qty = listQty(COST, 17);
  assert.equal(qty, 17);
  assert.deepEqual(wayRows(COST, qty), []);
  assert.equal(pickRange(COST, qty), null);
  assert.equal(listQty(COST, null), 10);
});

test("a missing or excluded pick cannot borrow a different grade's price or range", () => {
  const [pick, tool, high] = COST.estimates;
  const alternate = { ...pick, material: "Other grade", unit_cost_usd: 130 };
  for (const held of [
    { ...pick, spec_excluded: true },
    { ...pick, environment_excluded: true },
    { ...pick, unit_cost_usd: -1 },
    { ...pick, unit_cost_usd: NaN },
    { ...pick, finish_machining_excluded: { once_usd: 96.25, per_part_usd: 13.37, source: "Upper bound" } },
  ]) {
    const report = { ...COST, estimates: [held, alternate, tool, high] };
    assert.deepEqual(wayRows(report, 10).map((w) => w.price), ["$130.00", "$1,083.86"]);
    assert.deepEqual(priceFigs(report).map((f) => f.v), ["$108.50"]);
    assert.equal(pickRange(report, 10), null);
    assert.equal(crossoverLine(report), null);
  }
  const missing = { ...COST, estimates: [alternate, tool, high] };
  assert.equal(pickRange(missing, 10), null);
  assert.equal(crossoverLine(missing), null);
});

test("a crossover requires both routes, even when another lot of the tool is priced", () => {
  const [pick, tool, high] = COST.estimates;
  const held = { ...tool, quantity: 100, spec_excluded: true };
  const mixed = { ...COST, estimates: [...COST.estimates, held] };
  assert.equal(crossoverLine(mixed), null);
  assert.deepEqual(wayRows(mixed, 100).map((w) => w.price), ["$108.50"]);
  assert.equal(crossoverLine({ ...COST, estimates: [pick, high] }), null);
  assert.equal(crossoverLine({ ...COST, estimates: [tool] }), null);
  const other = { ...held, process: "wire_edm" };
  assert.equal(crossoverLine({ ...COST, estimates: [...COST.estimates, other] }), crossoverLine(COST));
  for (const crossover_qty of [-1, Infinity, NaN]) {
    assert.equal(crossoverLine({ ...COST, decision: { ...COST.decision, crossover_qty } }), null);
  }
});

test("shared check: can-make ways first by score, then can't; facts", () => {
  const d = {
    filename: "b.iges",
    created_at: "2026-10-18T03:39:00Z",
    face_count: 10,
    best_process: "dlp",
    geometry: null,
    universal_issues: [],
    process_scores: [
      { process: "cnc_turning", score: 0.2, verdict: "fail", issues: [{ code: "WALL_THICKNESS_PRECISION", severity: "warning", message: "" }, { code: "NOT_ROTATIONALLY_SYMMETRIC", severity: "error", message: "" }] },
      { process: "fdm", score: 0.9, verdict: "issues", issues: [{ code: "WALL_THICKNESS_PRECISION", severity: "warning", message: "" }] },
      { process: "dlp", score: 1, verdict: "pass", issues: [] },
    ],
  };
  const w = checkWays(d);
  assert.deepEqual(w.map((x) => `${x.name}:${x.verdict}:${x.count}`), ["Resin printing (DLP):Can make:0 findings", "Filament printing (FDM/FFF):Check:1 finding", "Turning:Can't:2 findings"]);
  assert.deepEqual(w[2].findings, ["Not a round part (must change)", "Walls near the limit, unconfirmed (advisory)"]);
  assert.deepEqual(checkFacts(d), { can: 2, cant: 1, total: 3 });
});

test("a cheaper redesign cannot look like the first price for the part as drawn", () => {
  const mill = COST.estimates[0];
  const casting = { ...COST.estimates[1], unit_cost_usd: 8.9 };
  const held = { ...casting, process: "injection_molding", dfm_ready: true, unit_cost_usd: 8.1 };
  const steps = wayRows({ ...COST, estimates: [casting, held, mill] }, 10);
  assert.deepEqual(steps.map(r => r.price), ["$118.74", "$8.10", "$8.90"]);
  assert.equal(steps[0].redesign, false);
  for (const s of steps.slice(1)) {
    assert.equal(s.redesign, true);
    assert.match(s.note, /Only after a design change/);
  }
});
