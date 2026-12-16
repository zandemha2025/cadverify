import type { CostDecisionGovernance } from "@/lib/api";
import type { BuyPrice } from "../part/buy-price";
import type { CostDispositionBasis } from "../../../lib/cost-disposition";

/** A prior approval remains in the audit record after the price stops being current. */
export type Standing = {
  is_stale?: boolean;
  rates?: { out_of_date: boolean } | null;
  supplier_basis_changed?: boolean;
  stale_reason?: string | null;
  approval_status?: string | null;
};

export function priceHeld(record: Standing): boolean {
  return record.stale_reason === "unverified_calibration";
}

export function priorStatus(record: Standing): "Quarantined" | "Out of date" | null {
  if (priceHeld(record)) return "Quarantined";
  return record.is_stale || record.rates?.out_of_date ? "Out of date" : null;
}

/** A supplier price change affects the signature, while the CAD estimate can still be used. */
export function approvalWarning(record: Standing) {
  return priorStatus(record) ?? (record.supplier_basis_changed ? "Out of date" : null);
}

export function currentlyApproved(record: Standing): boolean {
  return record.approval_status === "approved" && !approvalWarning(record);
}

/** No recorded price is different from a record that never stored the price fields. */
export function supplierBasisMatches(
  basis: CostDispositionBasis | null | undefined,
  amount: number | null,
  source: CostDispositionBasis["price_source"],
): boolean {
  if (basis?.supplier !== true || !Number.isSafeInteger(basis.quantity) || basis.quantity <= 0) return false;
  if (amount == null) return source == null && basis.usd_each === null && basis.price_source === null;
  return Number.isFinite(amount) && amount > 0 && (source === "you" || source === "parts_list")
    && basis.usd_each === amount && basis.price_source === source;
}

/** A successful price edit changes the relevance of each signature, never its history. */
export function afterSupplierPrice<T extends CostDecisionGovernance & { mesh_hash?: string }>(
  record: T, mesh: string, price: BuyPrice | null,
): T {
  if (record.mesh_hash !== mesh || record.user_disposition !== "supplier") return record;
  const changed = !supplierBasisMatches(record.disposition_basis, price?.usd_each ?? null, price?.source);
  if (changed === !!record.supplier_basis_changed) return record;
  const signoff = record.signoff;
  return {
    ...record,
    supplier_basis_changed: changed,
    signoff: !signoff || priorStatus(record) ? signoff : {
      ...signoff, stale: changed, stale_reason: changed ? "supplier_basis_changed" : null, stale_at: null,
    },
  };
}
