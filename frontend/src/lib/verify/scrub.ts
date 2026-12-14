/**
 * Crossover scrub interpolation — reads the REAL 6-point quantity ladder the cost
 * engine returned (QTY_LADDER: 1 · 100 · 1,000 · 2,000 · 5,000 · 10,000) and,
 * for any quantity the scrub lands on BETWEEN two computed points, interpolates
 * the unit cost along the amortization curve the two real points bracket.
 *
 * HONESTY: this NEVER fabricates a cost. At a computed point the value is the
 * engine's own number (exact:true). Between two computed points it is an explicit
 * interpolation of two real engine outputs (exact:false) — the caller labels it
 * "interpolated between N and M" so the read is never mistaken for a fresh compute.
 * Amortization (fixed/qty + variable) is ~linear in log-log, so we interpolate in
 * log(qty)×log(unit) space (falling back to linear-in-log(qty) if a bound is ≤ 0),
 * which tracks the real curve far better than a straight line between the points.
 *
 * Pure module (no React, no runtime relative imports beyond the sibling selector)
 * so it runs under the repo's `node --test` type-stripping runner. Tested in
 * scrub.test.ts.
 */
import type { CostReport } from "@/lib/api";

import { fractionToQty, makeNowEstimate, nearestQty, unitCostByQty } from "./derive.ts";
import { matchingPrice } from "./price-range.ts";

/** The Verify walk shares the engine's nearest computed route. Only an exact
 * quantity can carry its confidence; intermediate prices remain approximate. */
export function scrubSelection(cost: CostReport, fraction: number) {
  const quantities = cost.quantities.length ? cost.quantities : [1];
  const min = Math.min(...quantities);
  const max = Math.max(...quantities);
  const quantity = fractionToQty(fraction, min, max);
  const computedQuantity = nearestQty(quantities, quantity);
  const estimate = makeNowEstimate(cost, computedQuantity);
  const price = interpUnitCost(cost, estimate?.process, quantity, estimate?.material);
  const exact = price.exact && estimate?.quantity === quantity;
  const evidence = exact && estimate && estimate.unit_cost_usd === price.unit
    ? matchingPrice(cost.estimates, estimate.process, quantity, price.unit, estimate.material) : null;
  const confidence = evidence?.confidence ?? null;
  return { min, max, quantity, computedQuantity, estimate, price, exact, confidence, evidence };
}

export interface InterpPoint {
  /** the unit cost at the target qty — engine-exact at a point, interpolated
   *  between two, or null when the process has no computed estimates. */
  unit: number | null;
  /** the lower / upper REAL computed quantities that bracket the target. */
  lo: number;
  hi: number;
  /** true when the target IS a computed point (unit is the engine's own value). */
  exact: boolean;
  /** true when the target sits outside the ladder and was clamped to an end point. */
  clamped: boolean;
}

/**
 * The unit cost for `process` at `qty`, read off the engine's computed ladder.
 * Interpolates (log-log) between the two bracketing real points; clamps to the
 * nearest end point outside the ladder; exact at a computed point.
 */
export function interpUnitCost(
  cost: CostReport,
  process: string | null | undefined,
  qty: number,
  material?: string,
): InterpPoint {
  const map = unitCostByQty(cost, process, material);
  if (!map.size) return { unit: null, lo: qty, hi: qty, exact: false, clamped: false };
  // Keep unpriced lots as boundaries. Filtering them out would interpolate
  // straight through an explicitly withheld price.
  const qs = [...new Set([...cost.quantities, ...map.keys()])].sort((a, b) => a - b);

  const exact = map.get(qty);
  if (exact != null) return { unit: exact, lo: qty, hi: qty, exact: true, clamped: false };

  const first = qs[0];
  const last = qs[qs.length - 1];
  if (qty <= first) return { unit: map.get(first) ?? null, lo: first, hi: first, exact: false, clamped: true };
  if (qty >= last) return { unit: map.get(last) ?? null, lo: last, hi: last, exact: false, clamped: true };

  // bracket the target between two adjacent computed points
  let lo = first;
  let hi = last;
  for (let i = 0; i < qs.length - 1; i++) {
    if (qty >= qs[i] && qty <= qs[i + 1]) {
      lo = qs[i];
      hi = qs[i + 1];
      break;
    }
  }
  const cLo = map.get(lo);
  const cHi = map.get(hi);
  if (cLo == null || cHi == null) return { unit: null, lo, hi, exact: false, clamped: false };

  // position of qty along the log(qty) axis between the two points
  const t = (Math.log10(qty) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo));
  let unit: number;
  if (cLo > 0 && cHi > 0) {
    // log-log — tracks the fixed/qty amortization curve between the two real points
    const logc = Math.log10(cLo) + t * (Math.log10(cHi) - Math.log10(cLo));
    unit = Math.pow(10, logc);
  } else {
    // a non-positive bound (degenerate) — straight interpolation in log(qty)
    unit = cLo + t * (cHi - cLo);
  }
  return { unit, lo, hi, exact: false, clamped: false };
}
