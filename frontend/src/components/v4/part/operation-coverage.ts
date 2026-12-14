import type { CostEstimate, CostReport } from "@/lib/api";

type OperationEvidence = Partial<Pick<CostEstimate,
  "operation_scope" | "route_complete" | "missing_operations" | "finish_machining_excluded" | "line_items"
>>;
type PriceEvidence = OperationEvidence & Pick<CostEstimate, "environment_excluded" | "spec_excluded">;
export type RoutePrice = PriceEvidence & Pick<CostEstimate, "unit_cost_usd">;
type PricePick = RoutePrice & Pick<CostEstimate, "process" | "material">;

/** Keep legacy prices unless the record names an omission. Recheck registered
 * lines on read so a stale completion flag cannot put a blank on the chart. */
export function missingOperations(e: OperationEvidence): string[] {
  const missing = new Set<string>();
  if (e.missing_operations !== undefined) {
    if (!validNames(e.missing_operations)) return ["operation_scope"];
    for (const key of e.missing_operations) missing.add(key);
  }
  const scope = e.operation_scope;
  if (e.finish_machining_excluded || scope?.output === "near_net_blank") missing.add("finish_machining");
  if ("operation_scope" in e) {
    if (!scope || !validNames(scope.required) || !scope.required.length ||
        (scope.output !== undefined && scope.output !== "finished_part" && scope.output !== "near_net_blank")) {
      missing.add("operation_scope");
    } else {
      for (const key of scope.required) {
        const amount = e.line_items?.[key];
        if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) missing.add(key);
      }
    }
  }
  if (e.route_complete !== undefined && e.route_complete !== true && !missing.size) missing.add("operation_scope");
  return [...missing];
}

export function hasFinishedPrice(e: PriceEvidence & { unit_cost_usd: number | null }): boolean {
  return e.unit_cost_usd != null && Number.isFinite(e.unit_cost_usd) && e.unit_cost_usd >= 0 &&
    !e.environment_excluded && !e.spec_excluded && !missingOperations(e).length;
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
  return !pick.environment_excluded && !pick.spec_excluded && !missingOperations(pick).length;
}

/** Keep a historical crossover unless the record explicitly excludes every tooling price. */
export function toolingCrossover(report: CostReport): number | null {
  const decision = report.decision;
  if (decision?.crossover_qty == null) return null;
  const rows = report.estimates.filter((e) => e.process === decision.tooling_process);
  return rows.length && !rows.some(hasFinishedPrice) ? null : decision.crossover_qty;
}

function validNames(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((name) => typeof name === "string" && name.trim());
}
