import type { CostEstimate, CostReport } from "@/lib/api";
import { enginePick } from "./choice.ts";
import { isPriced, isWorkable, methodName, qtyWord, type Method } from "./model.ts";
import { finishedRows, gradeKey, needsRedesign, readyToMake, rowKey } from "./operation-coverage.ts";

export type CostRoute = Pick<CostEstimate, "process" | "material">;
type Series = Method & { key: string; material: string };

/** A decision needs a workable design. Cost also shows conditional prices for redesign. */
export function estimateFor(cost: CostReport | null, route: CostRoute | null, q: number): CostEstimate | null {
  if (!route) return null;
  const e = finishedRows(cost).get(rowKey(route, q));
  return readyToMake(e) ? e : null;
}

export function costSelection(
  methods: Method[], cost: CostReport | null, q: number, picked: CostRoute | null, choice: CostRoute | null,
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
  const recorded = find(choice);
  const recommendation = find(enginePick(cost, q));
  const requested = picked ?? choice;
  const selected = requested ? find(requested) : recommendation?.prices.has(q) && isWorkable(recommendation) ? recommendation : cheapest ?? ranked[0] ?? null;
  const estimate = selected?.prices.get(q) ?? null;
  const reason = picked ? "picked here" : choice ? "your choice"
    : selected && selected === recommendation && isWorkable(selected) ? "ScaleCAD’s pick" : selected === cheapest ? "cheapest" : "";
  const missing = requested && !estimate
    ? `No finished price for ${methodName(requested.process)} in ${requested.material} at ${qtyWord(q)}. Choose another order size or process.`
    : null;
  // chartModel keys each curve by code. Keep grades of the same process on separate lines.
  const curves = all.map(m => ({ ...m, code: m.key }));
  return { selected, estimate, reason, missing, recorded, cheapest, ranked, curves };
}
