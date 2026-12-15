/**
 * cost-decision — PURE helpers for the persisted should-cost artifact (no React).
 *
 * Two honesty-critical concerns live here:
 *
 *  1. STRING-KEYED QUANTITIES. The live `POST /validate/cost` decision and the
 *     PERSISTED `result_json.decision` both key `recommendation` / `if_redesigned`
 *     by quantity, but a JSONB round-trip turns the int keys into STRINGS
 *     ("50","5000"). The scrubber and charts speak in numbers. These readers
 *     normalize both directions so a saved decision re-renders identically to a
 *     live one — never a missing figure because "50" !== 50.
 *
 *  2. COMPARE-DIFF FORMATTING. The compare endpoint returns raw `delta_usd` /
 *     `delta_pct`; this formats them into signed, human strings and decides which
 *     side is cheaper, without inventing a number when one side has no estimate.
 *
 * Tested by cost-decision.test.ts on the repo's `node --test` runner.
 */
import type {
  CostDecision,
  CostReport,
  CostRecommendation,
  CostRedesigned,
  CostCompareUnitRow,
} from "@/lib/api";
import { measuredNumber, unitDollars } from "../components/v4/measurements.ts";
import { procLabel } from "./status.ts";
import { supportsPick, toolingCrossover } from "../components/v4/part/operation-coverage.ts";

/** Shared by live, saved and comparison views; a low-volume pick is not a universal winner. */
export function crossoverSummary(decision: CostDecision | null | undefined, report?: CostReport): string {
  if (!decision) return "";
  const picks = Object.entries(decision.recommendation);
  if (report && picks.some(([q, pick]) => !pick || !supportsPick(report, Number(q), pick))) {
    return "Some quantities lack a finished part price. Compare only the priced routes at your quantity.";
  }
  const processes = [...new Set(picks.map(([, r]) => r.process))];
  const head = processes.length === 1
    ? `${procLabel(processes[0])} is the lowest-cost eligible no-tooling route at the costed quantities.`
    : "The lowest-cost no-tooling route varies by quantity.";
  if (report && decision.crossover_qty != null && toolingCrossover(report) == null) {
    return "Pricing is incomplete for the tooling comparison. Check the routes at your quantity.";
  }
  if (decision.crossover_qty == null || !decision.tooling_process) {
    return `${head} No tooling crossover is identified.`;
  }
  return `${head} Estimated ${procLabel(decision.tooling_process)} crossover: ~${Math.round(decision.crossover_qty).toLocaleString()} units${decision.tooling_dfm_ready ? "." : "; requires redesign."} Compare the costed options at your quantity.`;
}

/* ------------------------------------------------------------------ */
/*  Feature flag                                                       */
/* ------------------------------------------------------------------ */

/**
 * `NEXT_PUBLIC_COST_PERSIST_UI` — the save/export/share/compare surface. Default
 * ON (this completes the demo artifact); only an explicit "0"/"false" opts out.
 */
export function costPersistUiEnabled(): boolean {
  const f = process.env.NEXT_PUBLIC_COST_PERSIST_UI;
  return f !== "0" && f !== "false";
}

/* ------------------------------------------------------------------ */
/*  String-keyed quantity readers                                      */
/* ------------------------------------------------------------------ */

/** Look up a quantity-keyed value tolerant of int-vs-string keys (JSONB). */
function lookupByQty<V>(
  map: Record<string, V> | null | undefined,
  qty: number | string
): V | null {
  if (!map) return null;
  const key = String(qty);
  if (Object.prototype.hasOwnProperty.call(map, key)) return map[key] ?? null;
  // Fall back to a numeric-equality scan (handles "50.0" vs "50", padded, etc.)
  const want = Number(qty);
  if (Number.isFinite(want)) {
    for (const k of Object.keys(map)) {
      if (Number(k) === want) return map[k] ?? null;
    }
  }
  return null;
}

/** The recommended process/cost at `qty` (string-key safe). */
export function recommendationForQty(
  decision: Pick<CostDecision, "recommendation"> | null | undefined,
  qty: number | string
): CostRecommendation | null {
  return lookupByQty(decision?.recommendation, qty);
}

/** The "cheaper if redesigned" alternative at `qty`, or null (string-key safe). */
export function redesignedForQty(
  decision: Pick<CostDecision, "if_redesigned"> | null | undefined,
  qty: number | string
): CostRedesigned | null {
  return lookupByQty(decision?.if_redesigned, qty);
}

/** The quantities a decision was costed at, as sorted numbers (keys may be strings). */
export function recommendedQuantities(
  decision: Pick<CostDecision, "recommendation"> | null | undefined
): number[] {
  if (!decision?.recommendation) return [];
  return Object.keys(decision.recommendation)
    .map((k) => Number(k))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
}

/* ------------------------------------------------------------------ */
/*  Compare-diff formatting                                            */
/* ------------------------------------------------------------------ */

export type DeltaDirection = "cheaper" | "pricier" | "flat" | "na";

export interface FormattedDelta {
  /** e.g. "-$3.20 (-12.5%)", "+$1.00 (+4%)", "no change", "—" */
  text: string;
  direction: DeltaDirection;
}

export function compareRoute(pick: CostCompareUnitRow["a"]): string {
  if (pick?.unit_cost_usd == null) return "";
  const source = pick.same_process_outside ? "Job shop" : pick.in_house ? "In house" : null;
  return [pick.process && procLabel(pick.process), pick.material, source].filter(Boolean).join(" · ");
}

export function priceChangePct(a: number | null, b: number | null): number | null {
  if (a == null || b == null || a <= 0 || b <= 0) return null;
  const percent = ((b - a) / a) * 100;
  return Number.isFinite(percent) ? percent : null;
}

export function formatPercentChange(pct: number): string {
  if (!Number.isFinite(pct)) return "—";
  if (pct === 0) return "0%";
  const size = Math.abs(pct);
  const number = size < .1 ? measuredNumber(size) : size.toLocaleString("en-US", { maximumFractionDigits: 1 });
  return `${pct > 0 ? "+" : "-"}${number}%`;
}

/**
 * Format a compare delta (B relative to A). Positive delta = B is pricier.
 * Returns "—" when either side lacks an estimate — never a fabricated number.
 */
export function formatUnitCostDelta(
  deltaUsd: number | null | undefined,
  deltaPct: number | null | undefined
): FormattedDelta {
  if (deltaUsd == null || !Number.isFinite(deltaUsd)) return { text: "—", direction: "na" };
  const change = deltaPct != null && Number.isFinite(deltaPct) ? deltaPct : 0;
  // Older results can have a real percentage next to a unit delta rounded to zero cents.
  if (deltaUsd === 0 && !change) return { text: "no change", direction: "flat" };
  const sign = deltaUsd > 0 ? "+" : "-";
  const pct = change ? ` (${formatPercentChange(change)})` : "";
  return {
    text: deltaUsd ? `${sign}${unitDollars(Math.abs(deltaUsd))}${pct}` : formatPercentChange(change),
    direction: (deltaUsd || change) > 0 ? "pricier" : "cheaper",
  };
}

/** Which decision is cheaper for a compare row: "a", "b", "equal", or "na". */
export function cheaperSide(row: CostCompareUnitRow): "a" | "b" | "equal" | "na" {
  const ua = row.a?.unit_cost_usd;
  const ub = row.b?.unit_cost_usd;
  if (ua == null || ub == null || !Number.isFinite(ua) || !Number.isFinite(ub) || ua <= 0 || ub <= 0) return "na";
  if (ua === ub) return "equal";
  return ua < ub ? "a" : "b";
}
