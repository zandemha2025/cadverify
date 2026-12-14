import test from "node:test";
import assert from "node:assert/strict";
import type {
  AssemblyAnalysis,
  InterferenceBlock,
  InterferencePair,
  PartAnalysis,
  PartInstance,
} from "./assembly.ts";
import { reviewAssembly, pairMeasurement, scanCoverage, routeVerdict, pricedEstimates } from "./assembly-review.ts";

const parts = ["A", "B", "C"].map((id, i) => ({
  id,
  name: "PLATE",
  tree_path: "top/" + id,
  world: { volume: i === 2 ? 30 : 40 },
})) as PartInstance[];
const row = (id: string, amount: number, design_id = "repeat") =>
  ({
    id,
    design_id,
    quantity: design_id === "repeat" ? 2 : 1,
    should_cost: {
      status: "OK",
      make_now_process: "chosen",
      estimates: [
        { process: "other", unit_cost_usd: 77 },
        { process: "chosen", unit_cost_usd: amount },
      ],
    },
  }) as PartAnalysis;
const priced = (rows: PartAnalysis[], missing: object[] = []) =>
  ({ per_part: rows, not_analyzed: missing }) as AssemblyAnalysis;
const block = (update: Partial<InterferenceBlock> = {}) => ({
  method: "mesh",
  pairs: [],
  contact_tolerance_mm: 0.25,
  pairs_cap: 5,
  pairs_capped: false,
  deadline_reached: false,
  meshed_parts: 3,
  candidate_pairs: 3,
  pairs_checked: 3,
  pairs_unresolved: 0,
  ...update,
});
test("separate matching names by backend group and cost each occurrence once", () => {
  const result = reviewAssembly(parts, priced([row("C", 3, "other"), row("B", 7), row("A", 7)]));
  assert.deepEqual(
    result.groups.map((g) => g.instances.map((p) => p.id)),
    [["A", "B"], ["C"]],
  );
  assert.equal(result.total, 17);
  assert.equal(result.priced, 3);
  assert.equal(result.make, 3);
  assert.equal(result.buy, 0);
});
test("never assign missing rows another instance's result or display a partial total", () => {
  const result = reviewAssembly(
    parts,
    priced([row("A", 7), row("C", 3, "other")], [{ id: "B", design_id: "repeat", reason: "stopped" }]),
  );
  assert.equal(result.total, null);
  assert.equal(result.priced, 2);
  assert.equal(result.make, 2);
  assert.equal(result.byId.has("B"), false);
  assert.equal(result.groups.length, 2);
  assert.equal(result.groups[0].unit, null);
});
test("withhold incomplete and invalid rates even if an alternative is present", () => {
  for (const partial of [
    row("A", Number.NaN),
    row("A", -1),
    row("A", 0),
    { ...row("A", 2), error: { code: "timeout", message: "pending" } },
    { ...row("A", 2), should_cost: { ...row("A", 2).should_cost!, make_now_process: "unavailable" } },
  ]) {
    const result = reviewAssembly(parts.slice(0, 1), priced([partial]));
    assert.equal(result.total, null);
    assert.equal(result.priced, 0);
  }
});
test("a catalogue estimate overrides the cost to make without turning into a supplier quote", () => {
  const buy = { ...row("A", 52), cots: { is_cots: true, buy_price_usd: 0.12 } } as PartAnalysis;
  const result = reviewAssembly(parts.slice(0, 1), priced([buy]));
  assert.equal(result.total, 0.12);
  assert.equal(result.buy, 1);
  assert.equal(result.make, 0);
});
test("a catalog match cannot override an invalid solid or an unfinished analysis", () => {
  const item = { ...row("A", 52), cots: { is_cots: true, buy_price_usd: 0.12 } } as PartAnalysis;
  for (const should_cost of [{ status: "GEOMETRY_INVALID" }, undefined]) {
    const result = reviewAssembly(parts.slice(0, 1), priced([{ ...item, should_cost }]));
    assert.equal(result.total, null);
    assert.equal(result.buy, 0);
  }
});
test("a pre-analysis group and a historical response can never invent a unit price", () => {
  assert.equal(reviewAssembly(parts, null).total, null);
  const one = reviewAssembly(parts, priced([{ ...row("C", 4), design_id: undefined }]));
  assert.equal(one.total, null);
  assert.equal(one.groups[0].unit, null);
});
test("crossed ribs show their measured volume with zero interior vertices", () => {
  const crossed = {
    type: "interpenetration",
    penetration_vertices: 0,
    overlap_volume_mm3: 1,
    min_gap_mm: 0,
  } as InterferencePair;
  assert.equal(pairMeasurement(crossed), "1 mm³");
  assert.equal(pairMeasurement({ ...crossed, overlap_volume_mm3: 0.0001 }), "0.0001 mm³");
  assert.equal(pairMeasurement({ ...crossed, overlap_volume_mm3: undefined }), "Volume unavailable");
  assert.equal(
    pairMeasurement({ ...crossed, overlap_volume_mm3: undefined, penetration_vertices: 20 }),
    "20 vertices inside",
  );
  assert.equal(pairMeasurement({ ...crossed, type: "contact", min_gap_mm: 0.125 }), "0.125 mm gap");
  assert.equal(pairMeasurement({ ...crossed, type: "contact", min_gap_mm: null }), "Gap unavailable");
});
test("partial mesh, deadline, capped, failed and historical scans disclose why the pairs are incomplete", () => {
  const report = scanCoverage(
    block({ meshed_parts: 2, pairs_checked: 0, pairs_unresolved: 1, deadline_reached: true, pairs_capped: true }),
    3,
  );
  assert.match(report.summary, /0 of 3/);
  assert.match(report.summary, /0.25 mm/);
  assert.match(report.warning, /1 part without a mesh/);
  assert.match(report.warning, /1 unresolved pair/);
  assert.match(report.warning, /time limit/);
  assert.match(report.warning, /pair limit/);
  assert.match(scanCoverage(block({ pairs_unresolved: undefined }), 3).warning, /earlier scan/);
  assert.match(scanCoverage(block({ pairs_checked: 2 }), 3).warning, /Incomplete/);
  assert.equal(scanCoverage(block(), 3).warning, "");
});

test("a rejected route or a mismatched review cannot supply a total", () => {
  for (const issue of ["failed", "withdrawn", "unfinished", "mismatched", "wrong lot", "duplicate"]) {
    const entry = row("A", 9);
    const cost = entry.should_cost!;
    const chosen = cost.estimates![1];
    chosen.dfm_verdict = "pass";
    chosen.quantity = 2;
    cost.cost_quantity = 2;
    if (issue === "failed") chosen.dfm_verdict = "fail";
    if (issue === "withdrawn") cost.withheld_routes = [{ process: "chosen", reasons: ["finish_machining"] }];
    if (issue === "unfinished") Object.assign(chosen, { route_complete: false });
    if (issue === "mismatched") cost.route_review = { process: "other", verdict: "pass", issue_count: 0, top_issues: [] };
    if (issue === "wrong lot") chosen.quantity = 100;
    if (issue === "duplicate") cost.estimates!.push({ ...chosen, unit_cost_usd: 12 });
    const result = reviewAssembly(parts.slice(0, 1), priced([entry]));
    assert.equal(result.total, null, issue);
    assert.equal(result.priced, 0, issue);
  }
});

test("the selected process needs its own evidence even when general geometry passes", () => {
  const entry = row("A", 9);
  entry.dfm_summary = { verdict: "pass", best_process: "other", issue_count: 0, top_issues: [] };
  assert.equal(routeVerdict(entry), "unknown");
  const cost = entry.should_cost!;
  const chosen = cost.estimates![1];
  chosen.dfm_verdict = "pass";
  cost.route_review = { process: "chosen", verdict: "issues", issue_count: 1, top_issues: [
    { code: "CHECK", message: "Confirm the profile", severity: "warning" },
  ] };
  assert.equal(routeVerdict(entry), "issues");
  cost.route_review = { process: "chosen", verdict: "pass", issue_count: 0, top_issues: [] };
  assert.equal(routeVerdict(entry), "pass");
  chosen.dfm_verdict = "issues";
  assert.equal(routeVerdict(entry), "issues");
  cost.withheld_routes = [{ process: "other", reasons: ["finish_machining"] }];
  assert.deepEqual(pricedEstimates(entry), [chosen]);
  cost.route_review.verdict = "fail";
  assert.equal(routeVerdict(entry), undefined);
  assert.equal(reviewAssembly(parts.slice(0, 1), priced([entry])).priced, 0);
});
