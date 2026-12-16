import type { CostReport } from "@/lib/api";
import { estimateFor, jobShopComparison, machinePrice, type CostRoute } from "./cost-selection.ts";
import { days, decideOptions, isWorkable, type DecideOption, type Disposition, type Method } from "./model.ts";

/** A row's rank can change when the order size changes. Only the route travels with it. */
export type DecisionPick = { kind: Disposition; route: CostRoute | null };

export function matchDecision(options: DecideOption[], pick: DecisionPick) {
  return options.find(o => !o.off && o.kind === pick.kind &&
    o.route?.process === pick.route?.process && o.route?.material === pick.route?.material) ?? null;
}

export function decisionEstimate(cost: CostReport | null, option: DecideOption | null, q: number) {
  if (!option || option.off || option.jobShop || option.route?.quantity !== q ||
      (option.kind !== "outside" && option.kind !== "inhouse")) return null;
  const e = estimateFor(cost, option.route, q);
  return e?.unit_cost_usd === option.cost ? e : null;
}

/** Keep chosen or recorded grades alongside the two cheapest outside estimates. */
export function pricedDecisions(methods: Method[], cost: CostReport | null, q: number, machineCount: number, picks: (DecisionPick | null)[]) {
  const twin = jobShopComparison(cost, q);
  const options = decideOptions(methods, cost, q, machineCount)
    .filter(o => o.kind !== "outside" || !machinePrice(cost, q, o.route));
  const side = twin?.price;
  if (side) {
    const m = methods.find(row => row.code === side.process);
    if (m && isWorkable(m)) {
      const at = options.findIndex(o => o.kind === "outside" || o.kind === "acquire");
      const replaceEmpty = options[at]?.kind === "outside" && options[at].off;
      options.splice(at < 0 ? options.length : at, replaceEmpty ? 1 : 0, {
        id: "job-shop", kind: "outside", label: "Make outside",
        sub: `${m.name} at a job shop · ${side.material} · ${days(side.lead_low_days, side.lead_high_days)}`,
        cost: side.unit_cost_usd, off: false, jobShop: side,
        route: { process: side.process, material: side.material, quantity: q },
      });
    }
  }
  for (const pick of picks) {
    if (!pick?.route || (pick.kind !== "inhouse" && pick.kind !== "outside") || matchDecision(options, pick)) continue;
    if (pick.kind === "outside" && machinePrice(cost, q, pick.route)) continue;
    const e = estimateFor(cost, pick.route, q);
    const m = methods.find(x => x.code === pick.route?.process);
    const inside = pick.kind === "inhouse";
    if (!e || !m || !isWorkable(m) || (inside && !m.inHouse)) continue;
    const index = options.findIndex(o => o.kind === "acquire");
    options.splice(index < 0 ? options.length : index, 0, {
      id: `chosen-${options.length}`,
      kind: pick.kind,
      label: inside ? "Make in-house" : "Make outside",
      sub: `${inside ? m.inHouse : m.name} · ${m.short} ${e.material} · ${days(e.lead_time?.low_days, e.lead_time?.high_days)}`,
      cost: e.unit_cost_usd,
      off: false,
      route: { process: e.process, material: e.material, quantity: q },
    });
  }
  return options;
}
