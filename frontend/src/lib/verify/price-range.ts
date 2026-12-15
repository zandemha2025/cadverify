import type { CostEstimate } from "@/lib/api";
import { hasFinishedPrice } from "../../components/v4/part/operation-coverage.ts";
import { rangeBasis, usableInterval, type CostInterval } from "../cost-range.ts";
import { unitDollars } from "../../components/v4/measurements.ts";

/** A measured interval may have a corrected point different from the unit price. */
export function priceRange(c: CostInterval | null | undefined) {
  if (!usableInterval(c)) return null;
  const { point_usd: point, low_usd: low, high_usd: high } = c;
  const fraction = point == null || !Number.isFinite(point) || point < low || point > high
    ? null : high === low ? 0.5 : (point - low) / (high - low);
  return { text: `${unitDollars(low)}–${unitDollars(high)} · ${rangeBasis(c)}`, fraction };
}

export function rangeText(e: CostEstimate | null) {
  if (e?.confidence) return priceRange(e.confidence)?.text ?? "Range unavailable";
  const pct = e?.est_error_band_pct;
  return pct != null && Number.isFinite(pct) && pct >= 0 ? `±${pct}% · No verified job data` : "Range unavailable";
}

/** The comparison API can omit the grade. Only one finished row may explain that price. */
export function matchingPrice(
  estimates: readonly CostEstimate[], process: string | null | undefined, quantity: number,
  unit: number | null, material?: string | null,
): CostEstimate | null {
  if (!process || unit == null) return null;
  const matches = estimates.filter((e) => e.process === process && e.quantity === quantity &&
    e.unit_cost_usd === unit && (material == null || material === e.material) && hasFinishedPrice(e));
  return matches.length === 1 ? matches[0] : null;
}
