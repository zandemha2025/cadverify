import type { CostDecisionGovernance } from "@/lib/api";
import { savedLotText } from "../../../lib/cost-disposition.ts";
import { quotedDollars } from "../measurements.ts";
import { outOfDate, type RouteOption } from "./facts.ts";
import { money, num, parts, way } from "./words.ts";

/** The saved terms stay attached to their order even while a different quantity is selected. */
export function supplierOrder(record: CostDecisionGovernance | null | undefined) {
  if (record?.user_disposition !== "supplier") return null;
  const basis = record.disposition_basis?.supplier === true ? record.disposition_basis : null;
  const quantity = basis && Number.isSafeInteger(basis.quantity) && basis.quantity > 0 ? parts(basis.quantity) : null;
  const amount = basis?.usd_each;
  const priced = amount != null && Number.isFinite(amount) && amount > 0;
  const source = basis?.price_source === "you" ? "entered manually" : basis?.price_source === "parts_list" ? "parts list" : null;
  const state = outOfDate(record) ? "Previous" : record.approval_status === "approved" ? "Approved" : "Recorded";
  return {
    k: `${state} supplier ${priced && source && quantity ? "price" : "choice"}`,
    v: priced ? `${quotedDollars(amount)} each` : amount === null ? "No price entered" : "Price not recorded",
    s: [priced && (source ?? "source not recorded"), quantity ?? "Quantity not recorded",
      priced && basis && savedLotText(basis)].filter(Boolean).join(" · "),
  };
}

/** Only the selected make route can supply the comparison, never the saved supplier order. */
export function comparisonEstimate(route: RouteOption | null, quantity: number | null) {
  if (!route || quantity == null) return null;
  const estimate = route.jobShop ? route.jobShop.price : route.est?.quantity === quantity ? route.est : null;
  if (!estimate || !Number.isFinite(estimate.unit_cost_usd)) return null;
  const label = route.jobShop ? "Job shop" : route.mine ? "In-house" : "Outside";
  return {
    k: `${label} estimate at ${num(quantity)}`,
    v: `${money(estimate.unit_cost_usd)} each`,
    s: `${way(route.process)} · ${route.material}`,
  };
}
