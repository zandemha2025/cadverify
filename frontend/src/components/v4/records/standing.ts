/** A prior approval remains in the audit record after the price stops being current. */
export type Standing = {
  is_stale?: boolean;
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

export function currentlyApproved(record: Standing): boolean {
  return record.approval_status === "approved" && !priorStatus(record);
}
