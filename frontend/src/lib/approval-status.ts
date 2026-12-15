import { outOfDate, type ReviewFreshness } from "../components/v4/records/facts.ts";

type Status = ReviewFreshness & { approval_status?: string | null };

export function governanceLabel(
  row: Status
): { label: string; tone: "pass" | "warn" | "neutral" } {
  if (outOfDate(row)) return { label: "Stale", tone: "warn" };
  if (row.approval_status === "approved") {
    return { label: "Approved", tone: "pass" };
  }
  return { label: "Unreviewed", tone: "neutral" };
}

export function riskLabel(d: Status): string | null {
  if (outOfDate(d)) return "stale";
  if (d.approval_status !== "approved") return "unapproved";
  return null;
}

export function selectionWarning(rows: Status[]): string | null {
  if (rows.some(d => d.is_stale || d.supplier_basis_changed || d.approval_status !== "approved")) {
    return "This will be an internal draft. Recheck outdated records, approve all records and rebuild before sharing or downloading.";
  }
  if (rows.some(outOfDate)) return "Rates changed after pricing. Review these estimates before sharing or downloading.";
  return null;
}
