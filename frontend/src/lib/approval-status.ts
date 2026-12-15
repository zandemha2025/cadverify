import { approvalWarning, priceHeld, type Standing } from "../components/v4/records/standing.ts";

export function governanceLabel(
  row: Standing
): { label: string; tone: "pass" | "warn" | "neutral" } {
  if (priceHeld(row)) return { label: "Quarantined", tone: "warn" };
  if (approvalWarning(row)) return { label: "Stale", tone: "warn" };
  if (row.approval_status === "approved") {
    return { label: "Approved", tone: "pass" };
  }
  return { label: "Unreviewed", tone: "neutral" };
}

export function riskLabel(d: Standing): string | null {
  if (priceHeld(d)) return "quarantined";
  if (approvalWarning(d)) return "stale";
  if (d.approval_status !== "approved") return "unapproved";
  return null;
}

export function selectionWarning(rows: Standing[]): string | null {
  if (rows.some(d => priceHeld(d) || d.is_stale || d.supplier_basis_changed || d.approval_status !== "approved")) {
    return "This will be an internal draft. Recheck outdated records, approve all records and rebuild before sharing or downloading.";
  }
  if (rows.some(approvalWarning)) return "Rates changed after pricing. Review these estimates before sharing or downloading.";
  return null;
}
