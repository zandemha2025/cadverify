import type { CostEstimate, CostReport } from "@/lib/api";

type RoutePrice = Pick<CostEstimate, "unit_cost_usd" | "environment_excluded" | "spec_excluded" | "finish_machining_excluded">;
type PricePick = RoutePrice & Pick<CostEstimate, "process" | "material">;

/** A near-net blank excludes finish machining. Its add-on is only an upper bound. */
export function hasFinishedPrice(e: RoutePrice): boolean {
  return Number.isFinite(e.unit_cost_usd) && e.unit_cost_usd >= 0 &&
    !e.environment_excluded && !e.spec_excluded && !e.finish_machining_excluded;
}

/** Verify a saved recommendation against the matching estimate before displaying its price. */
export function recommendedEstimate<T extends PricePick & Pick<CostEstimate, "quantity">>(
  estimates: T[], q: number, pick: PricePick,
): T | undefined {
  if (!hasFinishedPrice(pick)) return undefined;
  return estimates.find((e) =>
    e.quantity === q && e.process === pick.process && e.material === pick.material && hasFinishedPrice(e));
}

/** Some historical decisions carry the pick alone. When rows are present they must back it. */
export function supportsPick(report: CostReport, q: number, pick: PricePick): boolean {
  return report.estimates?.length ? !!recommendedEstimate(report.estimates, q, pick) : hasFinishedPrice(pick);
}

/** Old progress entries can name a process without a price. Only the label
 * may use that evidence. Comparisons and totals still require a priced row. */
export function supportsProcessLabel(report: CostReport, q: number, pick: PricePick): boolean {
  if (report.estimates?.length || Object.hasOwn(pick, "unit_cost_usd")) return supportsPick(report, q, pick);
  return !pick.environment_excluded && !pick.spec_excluded && !pick.finish_machining_excluded;
}

/** Keep a historical crossover unless the record explicitly excludes every tooling price. */
export function toolingCrossover(report: CostReport): number | null {
  const decision = report.decision;
  if (decision?.crossover_qty == null) return null;
  const rows = report.estimates.filter((e) => e.process === decision.tooling_process);
  return rows.length && !rows.some(hasFinishedPrice) ? null : decision.crossover_qty;
}
