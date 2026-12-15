import type { CostEstimate, CostReport } from "@/lib/api";
import { readVerification } from "../../../lib/verify/verification.ts";
import { enginePick, pairAt } from "./choice.ts";
import { isPriced, isWorkable, methodName, qtyWord, type Method } from "./model.ts";
import { finishedRows, gradeKey, needsRedesign, readyToMake, rowKey, supportsPick } from "./operation-coverage.ts";

export type CostRoute = Pick<CostEstimate, "process" | "material">;
type Series = Method & { key: string; material: string };

/** A decision needs a workable design. Cost also shows conditional prices for redesign. */
export function estimateFor(cost: CostReport | null, route: CostRoute | null, q: number): CostEstimate | null {
  if (!route) return null;
  const e = finishedRows(cost).get(rowKey(route, q));
  return readyToMake(e) ? e : null;
}

/** Only the cheapest outside offer is retained. Its absence never turns a machine price into a shop price. */
export function machinePrice(cost: CostReport | null, q: number, route: CostRoute | null | undefined): boolean {
  if (!cost || !route) return false;
  const pair = cost.decision?.options?.[String(q)];
  const pick = cost.decision?.recommendation?.[String(q)];
  const matches = (side: CostRoute | null | undefined) => side?.process === route.process && side.material === route.material;
  if (matches(pair?.in_house) || (pair?.outside?.same_process && matches(pair.outside))
      || ((pick?.in_house || pick?.same_process_outside) && matches(pick))) return true;
  const fit = readVerification(cost)?.per_route?.[route.process];
  return (fit?.verdict === "makeable_in_house" || fit?.verdict === "makeable_with_secondary_op")
    && !!cost.estimates?.some(e => e.quantity === q && matches(e));
}

// A job shop can use the very same process, grade and lot as your machine.
// The process table only has your machine's row, even when the job shop wins.
export function jobShopComparison(cost: CostReport | null, q: number) {
  const decision = cost?.decision;
  if (!cost || !decision) return null;
  const pick = decision.recommendation?.[String(q)];
  const offer = decision.options?.[String(q)]?.outside;
  const route = pick?.same_process_outside ? pick : offer?.same_process ? offer : null;
  if (!route) return null;
  const matches = (row: CostRoute | null | undefined) => row?.process === route.process && row.material === route.material;
  const eligible = estimateFor(cost, route, q) && supportsPick(cost, q, route)
    && (decision.options === undefined || pairAt(cost, q));
  return { matches, price: eligible ? route : null };
}

export function costSelection(
  methods: Method[], cost: CostReport | null, q: number, picked: CostRoute | null, choice: (CostRoute & { kind?: string }) | null,
) {
  const visible = new Map(methods.filter(isPriced).map(m => [m.code, m]));
  const series = new Map<string, Series>();
  for (const e of finishedRows(cost).values()) {
    if (!e) continue;
    const method = visible.get(e.process);
    if (!method?.prices.has(e.quantity)) continue;
    const key = gradeKey(e);
    let row = series.get(key);
    if (!row) {
      row = { ...method, key, material: e.material, prices: new Map() };
      series.set(key, row);
    }
    row.prices.set(e.quantity, e);
    if (e.quantity === q && needsRedesign(e)) {
      row.verdict = "bad";
      row.inHouse = null;
    }
  }
  const all = [...series.values()];
  const ranked = all.filter(m => m.prices.has(q))
    .sort((a, b) => a.prices.get(q)!.unit_cost_usd - b.prices.get(q)!.unit_cost_usd);
  const cheapest = ranked.find(isWorkable) ?? null;
  const find = (route: CostRoute | null) => route ? series.get(gradeKey(route)) ?? null : null;
  const twin = jobShopComparison(cost, q);
  const savedOutside = choice?.kind === "outside" && twin?.matches(choice);
  const recorded = choice?.kind === "outside" && machinePrice(cost, q, choice) ? null : find(choice);
  const recommendation = find(enginePick(cost, q));
  const requested = picked ?? choice;
  const selected = requested ? find(requested) : recommendation?.prices.has(q) && isWorkable(recommendation) ? recommendation : cheapest ?? ranked[0] ?? null;
  const estimate = selected?.prices.get(q) ?? null;
  const inHouse = machinePrice(cost, q, estimate);
  const reason = inHouse ? "in-house estimate" : picked ? "picked here" : choice ? "your choice"
    : selected && selected === recommendation && isWorkable(selected) ? "ScaleCAD’s pick" : selected === cheapest ? "cheapest" : "";
  const missing = requested && !estimate
    ? `No finished price for ${methodName(requested.process)} in ${requested.material} at ${qtyWord(q)}. Choose another order size or process.`
    : null;
  // chartModel keys each curve by code. Keep grades of the same process on separate lines.
  const curves = all.map(m => ({ ...m, code: m.key }));
  return { selected, estimate, reason, missing, recorded, cheapest, ranked, curves, inHouse, jobShop: twin?.price ?? null, savedOutside };
}
