/**
 * Unit tests for the portfolio PATCH path (program-api.ts) — Wave-B W6-1.
 *
 * The Programs view used to refetch the WHOLE portfolio (a rate-limited read)
 * after every assign / setVolume / unassign, driving itself into a 1-hour 429
 * lockout during heavy triage. The fix patches in-memory state from the write's
 * `portfolio_delta` instead. These tests pin the load-bearing invariant:
 *
 *   applyPortfolioDelta(stalePortfolio, mesh, delta) yields the SAME displayed
 *   figures a full `GET /portfolio` refetch would — the rollup NEVER drifts from
 *   the engine. (The delta is the backend's own build_portfolio output, so the
 *   test derives the delta from a "refetched" portfolio and asserts equality.)
 *
 * Runs on the repo's zero-dependency runner: `node --test` with native TS type
 * stripping.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyPortfolioDelta,
  parseAnnualVolume,
  resolvedAnnualVolume,
  annualDemandFeedback,
  annualDollars,
  declaredPrograms,
  rowsInProgram,
  type Portfolio,
  type PortfolioRow,
  type PortfolioDelta,
} from "./program-rollup.ts";

test("annual volume preserves whole counts and distinguishes clearing from invalid input", () => {
  for (const text of ["", "  "]) assert.equal(parseAnnualVolume(text), null);
  for (const text of ["1", " 50 ", "2147483647"]) assert.equal(parseAnnualVolume(text), Number(text));
  for (const text of ["0", "-5", "1.5", "1e3", "1,000", "abc", "2147483648", "9007199254740993"]) {
    assert.equal(parseAnnualVolume(text), undefined, text);
  }
});

function row(over: Partial<PortfolioRow> = {}): PortfolioRow {
  return {
    part_key: "mA",
    filename: "a.stl",
    lifecycle_state: "Costed",
    make_now_process: "cnc_3axis",
    unit_cost: { usd: 230, qty: 1000, currency: "USD", withheld: false, withheld_reason: null, validated: false },
    quantities: [1000],
    validated: false,
    crossover_qty: null,
    savings: null,
    ...over,
  };
}

test("BOM demand stays visible and counted even when exact-quantity cost is withheld", () => {
  const linked = row({
    context: { program: "Assembly", parent_assembly: null, units_per_parent: null, annual_volume: 55, provenance: "user" },
    resolved_annual_volume: 1008, annual_volume_basis: "bom_rollup", annualized_cost_usd: null,
  });
  assert.equal(resolvedAnnualVolume(linked), 1008);
  assert.match(annualDemandFeedback(linked), /1,008 parts\/yr from BOM/);
  assert.match(annualDemandFeedback(linked), /re-verify/);
  const portfolio: Portfolio = { summary: summary(undefined), rows: [linked] };
  assert.equal(declaredPrograms(portfolio)[0].declared_volume_parts, 1);
  assert.equal(declaredPrograms(portfolio)[0].exposed_parts, 0);
  assert.equal(resolvedAnnualVolume({ ...linked, resolved_annual_volume: null }), null);
  assert.equal(resolvedAnnualVolume({ ...linked, resolved_annual_volume: undefined }), 55);
  assert.match(annualDemandFeedback({ ...linked, resolved_annual_volume: 1000, annualized_cost_usd: 10960 }), /exact-quantity exposure computed/);
  assert.equal(resolvedAnnualVolume({ annual_volume: 55, resolved_annual_volume: 1008 }), 1008);
  assert.equal(resolvedAnnualVolume({ annual_volume: 55, resolved_annual_volume: null }), null);
  assert.equal(resolvedAnnualVolume({ annual_volume: 55 }), 55);
  assert.equal(resolvedAnnualVolume(null), null);
});

/** The delta the backend PUT returns = the slice of a full (re)build_portfolio. */
function deltaFromRefetch(refetched: Portfolio, mesh: string): PortfolioDelta {
  return {
    row: refetched.rows.find((r) => r.part_key === mesh) ?? null,
    programs: refetched.summary.programs ?? [],
  };
}

function exposureOf(p: Portfolio, program: string): number | null {
  const rows = rowsInProgram(p, program).filter((r) => r.annualized_cost_usd != null);
  if (!rows.length) return null;
  return rows.reduce((s, r) => s + (r.annualized_cost_usd ?? 0), 0);
}

const summary = (programs: Portfolio["summary"]["programs"]): Portfolio["summary"] => ({
  parts: 2, costed: 2, drafted: 0, excluded_no_cost_count: 0, truncated: false, posture: {}, programs,
});

test("patched exposure equals a full refetch after a volume edit (230000)", () => {
  const mesh = "mA";
  // Stale client state: pA @ 1000 units → $230,000/yr; pB assigned, no volume yet.
  const stale: Portfolio = {
    summary: summary([{ program: "Actuator", parts: 2, annualized_cost_usd: 230000, annualized_savings_usd: null }]),
    rows: [
      row({ part_key: mesh, context: { program: "Actuator", parent_assembly: null, units_per_parent: null, annual_volume: 1000, provenance: "user" }, annualized_cost_usd: 230000 }),
      row({ part_key: "mB", filename: "b.stl", unit_cost: { usd: 100, qty: 500, currency: "USD", withheld: false, withheld_reason: null, validated: false }, context: { program: "Actuator", parent_assembly: null, units_per_parent: null, annual_volume: null, provenance: "user" }, annualized_cost_usd: null }),
    ],
  };

  // What a FULL refetch would show after declaring pB @ 654.68... units — use an
  // integer volume so the number is exact: pB 100 × 654 = 65,400 → program 295,400.
  const refetched: Portfolio = {
    summary: summary([{ program: "Actuator", parts: 2, annualized_cost_usd: 295400, annualized_savings_usd: null }]),
    rows: [
      stale.rows[0],
      row({ part_key: "mB", filename: "b.stl", unit_cost: { usd: 100, qty: 500, currency: "USD", withheld: false, withheld_reason: null, validated: false }, context: { program: "Actuator", parent_assembly: null, units_per_parent: null, annual_volume: 654, provenance: "user" }, annualized_cost_usd: 65400 }),
    ],
  };

  const patched = applyPortfolioDelta(stale, "mB", deltaFromRefetch(refetched, "mB"));

  // Same program rollup (the index card figure) …
  assert.deepEqual(declaredPrograms(patched), declaredPrograms(refetched));
  // … and the same client-summed exposure (the detail-screen figure).
  assert.equal(exposureOf(patched, "Actuator"), exposureOf(refetched, "Actuator"));
  assert.equal(exposureOf(patched, "Actuator"), 295400);
});

test("patched view equals refetch when unassign empties a program", () => {
  const stale: Portfolio = {
    summary: summary([{ program: "Solo", parts: 1, annualized_cost_usd: 230000, annualized_savings_usd: null }]),
    rows: [
      row({ part_key: "mA", context: { program: "Solo", parent_assembly: null, units_per_parent: null, annual_volume: 1000, provenance: "user" }, annualized_cost_usd: 230000 }),
    ],
  };
  // A refetch after unassigning: the part is still a costed row but carries no
  // program; the "Solo" program vanishes entirely (programs → []).
  const refetched: Portfolio = {
    summary: summary(undefined),
    rows: [row({ part_key: "mA", context: { program: null, parent_assembly: null, units_per_parent: null, annual_volume: 1000, provenance: "user" }, annualized_cost_usd: 230000 })],
  };

  const patched = applyPortfolioDelta(stale, "mA", deltaFromRefetch(refetched, "mA"));

  assert.deepEqual(declaredPrograms(patched), declaredPrograms(refetched)); // both []
  assert.equal(rowsInProgram(patched, "Solo").length, 0);
  assert.equal(patched.rows.length, 1); // the row survives, just unassigned
});

test("annual cost and the program total retain cents", () => {
  assert.equal(annualDollars(85963.2), "$85,963.20");
  assert.equal(annualDollars(0.01), "$0.01");
  assert.equal(annualDollars(0), "$0");
  assert.equal(annualDollars(1000000.03), "$1,000,000.03");
  assert.equal(annualDollars(NaN), "—");
  const context = { program: "Pilot", parent_assembly: null, units_per_parent: null, annual_volume: 7, provenance: "user" };
  const program = declaredPrograms({
    rows: [row({ context, annualized_cost_usd: 7.04 }), row({ context, part_key: "mB", annualized_cost_usd: 0.01 }),
      row({ context, part_key: "mC", annualized_cost_usd: null })],
    summary: { ...summary([]), parts: 3, costed: 3 },
  })[0];
  assert.equal(program.exposed_parts, 2);
  assert.equal(annualDollars(program.annualized_cost_usd!), "$7.05");
});
