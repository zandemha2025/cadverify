/** A prior approval remains in the audit record after the price stops being current. */
export type Standing = {
  is_stale?: boolean;
  supplier_basis_changed?: boolean;
  stale_reason?: string | null;
  approval_status?: string | null;
};

export function priceHeld(record: Standing): boolean {
  return record.stale_reason === "unverified_calibration";
}

export function priorStatus(record: Standing): "Quarantined" | "Out of date" | null {
  if (priceHeld(record)) return "Quarantined";
  return record.is_stale ? "Out of date" : null;
}

/** A supplier price change affects the signature, while the CAD estimate can still be used. */
export function approvalWarning(record: Standing) {
  return priorStatus(record) ?? (record.supplier_basis_changed ? "Out of date" : null);
}

export function currentlyApproved(record: Standing): boolean {
  return record.approval_status === "approved" && !approvalWarning(record);
}
