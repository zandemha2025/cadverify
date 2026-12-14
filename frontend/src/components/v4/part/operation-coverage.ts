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

type CrossoverReport = {
  estimates: (PricePick & { quantity: number })[];
  decision: {
    crossover_qty?: number | null;
    tooling_process?: string | null;
    make_now_process?: string | null;
    make_now_material?: string | null;
    recommendation?: Record<string, PricePick | null>;
  } | null;
};

/** One crossover describes the whole comparison. A priced point cannot stand
 * in for another lot explicitly excluded on either side of that comparison. */
export function toolingCrossover(report: CrossoverReport): number | null {
  const d = report.decision;
  const x = d?.crossover_qty;
  if (!d?.tooling_process || x == null || !Number.isFinite(x) || x <= 0) return null;
  const rows = report.estimates ?? [];
  const tools = rows.filter((e) => e.process === d.tooling_process);
  if (!tools.length || !tools.every(hasFinishedPrice)) return null;
  const picks = Object.entries(d.recommendation ?? {});
  for (const [qty, pick] of picks) {
    if (!pick || !recommendedEstimate(rows, Number(qty), pick)) return null;
  }
  if (!d.make_now_process) return picks.some(([, pick]) => pick?.process !== d.tooling_process) ? x : null;
  const make = rows.filter((e) => e.process === d.make_now_process && (!d.make_now_material || e.material === d.make_now_material));
  return d.make_now_process !== d.tooling_process && make.length && make.every(hasFinishedPrice) ? x : null;
}

/** Older decisions can switch to tooling at high volumes. Keep the named
 * make route on the other side of that comparison at the exact same lot. */
export function makeForComparison(report: CostReport, q: number): PricePick | null {
  const d = report.decision;
  if (!d) return null;
  const pick = d.recommendation?.[String(q)];
  if (pick) {
    if (!recommendedEstimate(report.estimates, q, pick)) return null;
    if (pick.process !== d.tooling_process) return pick;
  } else if (Object.keys(d.recommendation ?? {}).length) return null;
  if (!d.make_now_process || d.make_now_process === d.tooling_process) return null;
  return report.estimates.find((e) => e.quantity === q && e.process === d.make_now_process &&
    e.material === d.make_now_material && hasFinishedPrice(e)) ?? null;
}

/** A saved model note can repeat the same comparison in prose. */
export function decisionNote(report: CostReport | null | undefined): string | null {
  const d = report?.decision;
  if (!report || !d?.note) return null;
  if (d.crossover_qty != null && toolingCrossover(report) == null) return null;
  return d.note;
}

function validNames(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((name) => typeof name === "string" && name.trim());
}
