import type { CostDecisionGovernance } from "./api";
import type { CostDisposition } from "./cost-disposition";

// Preserve the exact timestamps the reviewer saw, including sub-millisecond edits.
export function reviewStamp(reviewed: CostDecisionGovernance | null | undefined) {
  return {
    disposition_updated_at: reviewed?.disposition_updated_at ?? null,
    approved_at: reviewed?.approved_at ?? null,
  };
}

export type SupplierTerms = {
  usd_each: number | null;
  source: "you" | "parts_list" | null;
};

export function supplierTermsSeen(price: SupplierTerms | null): SupplierTerms {
  if (price === null) return { usd_each: null, source: null };
  const { usd_each, source } = price;
  if (usd_each == null || !Number.isFinite(usd_each) || usd_each <= 0 || (source !== "you" && source !== "parts_list")) {
    throw new Error("Check the supplier price and its source before recording this decision.");
  }
  return { usd_each, source };
}

export interface DispositionInput {
  disposition: CostDisposition | null;
  note?: string | null;
  quantity?: number;
  process?: string;
  material?: string;
  expected_supplier?: SupplierTerms;
}

export function dispositionRequest(reviewed: CostDecisionGovernance | null | undefined, input: DispositionInput) {
  const { disposition, quantity, process, material, expected_supplier } = input;
  const change = {
    disposition,
    note: disposition ? input.note?.trim() || null : null,
    expected_review: reviewStamp(reviewed),
  };
  if (!disposition || quantity == null) return change;
  if (disposition === "supplier") {
    if (!expected_supplier) throw new Error("Review the supplier price before recording this decision.");
    return { ...change, quantity, expected_supplier };
  }
  return { ...change, quantity, ...(process && { process, ...(material && { material }) }) };
}

export function afterSupplierPrice<T extends CostDecisionGovernance & { mesh_hash?: string }>(
  decision: T, mesh: string, price: SupplierTerms | null,
): T {
  if (decision.mesh_hash !== mesh || decision.user_disposition !== "supplier") return decision;
  const basis = decision.disposition_basis;
  const changed = !basis?.supplier || !basis.quantity
    || (basis.usd_each ?? null) !== (price?.usd_each ?? null)
    || (basis.price_source ?? null) !== (price?.source ?? null);
  return changed === !!decision.supplier_basis_changed ? decision : { ...decision, supplier_basis_changed: changed };
}
