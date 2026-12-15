import type { CostReport } from "@/lib/api";
import type { Choice } from "./choice.ts";
import { estimateFor, jobShopComparison, machinePrice } from "./cost-selection.ts";
import { isWorkable, methodOffer, type Method } from "./model.ts";
import { readyToMake } from "./operation-coverage.ts";

/** A process row normally shows its cheapest grade. A recorded choice names one grade and where to make it. */
export function choiceMethod(method: Method, choice: Choice | null, cost: CostReport | null, q: number): Method {
  if (!choice || method.code !== choice.process) return method;
  const inHouse = choice.kind === "inhouse" ? method.inHouse : null;
  const available = isWorkable(method) && method.prices.has(q) && (choice.kind === "outside" || inHouse);
  const prices = new Map(method.prices);
  if (choice.kind === "outside" && machinePrice(cost, q, choice)) {
    const twin = jobShopComparison(cost, q);
    prices.delete(q);
    const jobShop = available && twin?.matches(choice) && twin.price ? { ...twin.price, quantity: q } : undefined;
    return { ...method, material: choice.material, inHouse, prices, jobShop };
  }
  const estimate = available ? estimateFor(cost, choice, q) : null;
  if (estimate) prices.set(q, estimate);
  else prices.delete(q);
  return { ...method, material: choice.material, inHouse, prices };
}

/** Job shop offers already passed the exact grade, quantity and DFM checks. */
export function choiceTarget(method: Method, q: number) {
  if (!isWorkable(method) || method.members.length !== 1) return null;
  if (method.jobShop?.quantity !== q && !readyToMake(method.prices.get(q))) return null;
  return methodOffer(method, q);
}
