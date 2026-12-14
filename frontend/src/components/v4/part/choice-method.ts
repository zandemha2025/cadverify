import type { CostReport } from "@/lib/api";
import type { Choice } from "./choice.ts";
import { estimateFor } from "./cost-selection.ts";
import { isWorkable, type Method } from "./model.ts";

/** A process row normally shows its cheapest grade. A recorded choice names one grade and where to make it. */
export function choiceMethod(method: Method, choice: Choice | null, cost: CostReport | null, q: number): Method {
  if (!choice || method.code !== choice.process) return method;
  const inHouse = choice.kind === "inhouse" ? method.inHouse : null;
  const available = isWorkable(method) && method.prices.has(q) && (choice.kind === "outside" || inHouse);
  const estimate = available ? estimateFor(cost, choice, q) : null;
  const prices = new Map(method.prices);
  if (estimate) prices.set(q, estimate);
  else prices.delete(q);
  return { ...method, material: choice.material, inHouse, prices };
}
