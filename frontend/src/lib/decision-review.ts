/** Only echo what the reviewer saw. Converting to Date discards sub-millisecond edits. */
import type { CostDecisionGovernance } from "./api";
import type { CostDisposition } from "./cost-disposition";

export function reviewStamp(shown: CostDecisionGovernance | null | undefined) {
  return {
    disposition_updated_at: shown?.disposition_updated_at ?? null,
    approved_at: shown?.approved_at ?? null,
  };
}

export interface SupplierTerms {
  usd_each: number | null;
  source: "you" | "parts_list" | null;
}

export function supplierTermsSeen(price: SupplierTerms | null): SupplierTerms {
  if (price === null) return { usd_each: null, source: null };
  const { usd_each, source } = price;
  if (usd_each == null || !Number.isFinite(usd_each) || usd_each <= 0 || (source !== "you" && source !== "parts_list")) {
    throw new Error("Review the supplier price and source before recording this decision.");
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
  const basic = {
    disposition,
    note: disposition ? input.note?.trim() || null : null,
    expected_review: reviewStamp(reviewed),
  };
  if (!disposition || quantity == null) return basic;
  if (disposition === "supplier") {
    if (!expected_supplier) throw new Error("Review the supplier terms before recording this decision.");
    return { ...basic, quantity, expected_supplier };
  }
  return { ...basic, quantity, ...(process && { process, ...(material && { material }) }) };
}
