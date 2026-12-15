import { currentlyApproved } from "./standing.ts";
import type { CostDecisionGovernance, RfqPackageDetail, RfqPackageSummary } from "@/lib/api";
import type { PackagePreviewItem } from "./api";

const CAD_TOO_LARGE = "Saved CAD exceeds the package size limit.";
const NOT_FOUND = "No CAD file found for this record.";
const UNCONFIRMED = "CAD availability unconfirmed.";

function unavailable(reason?: string | null) {
  if (reason === "mismatch") return "CAD unavailable. The file does not match the checked part.";
  if (reason === "unreadable" || reason === "kept_source_unreadable") return "CAD unavailable. ScaleCAD could not read the file.";
  return "CAD unavailable.";
}

/** The preview's cad_kept flag means eligible for this package, not retained in storage. */
export function previewCad(kept?: boolean | null, tooLarge?: boolean, reason?: PackagePreviewItem["cad_unavailable_reason"]) {
  if (tooLarge === true || reason === "too_large") return { state: "oversize", label: CAD_TOO_LARGE } as const;
  if (reason === "not_kept") return { state: "absent", label: NOT_FOUND } as const;
  if (kept === false || reason) return { state: "unavailable", label: unavailable(reason) } as const;
  if (kept === true) return { state: "available", label: "CAD available" } as const;
  return { state: "unknown", label: UNCONFIRMED } as const;
}

/** A price-only response can arrive after the selected record's CAD check. */
export function mergePreview(next: PackagePreviewItem, prior?: PackagePreviewItem): PackagePreviewItem {
  if (next.cad_kept != null || next.cad_too_large || next.cad_unavailable_reason || !prior || prior.id !== next.id) return next;
  const { cad_kept, cad_too_large, cad_unavailable_reason, cad_package_only } = prior;
  return { ...next, cad_kept, cad_too_large, cad_unavailable_reason, cad_package_only };
}

export function previewCounts(parts: (PackagePreviewItem | undefined)[], missing: number) {
  const counts = { available: 0, oversize: 0, absent: 0, unavailable: 0, unknown: missing };
  for (const p of parts) counts[previewCad(p?.cad_kept, p?.cad_too_large, p?.cad_unavailable_reason).state]++;
  return counts;
}

type Release = Pick<RfqPackageSummary, "release_ready" | "stale_count" | "item_count" | "approved_count">;

export function isDraft(p: Release) {
  return p.release_ready !== true || p.stale_count !== 0 || !(p.item_count > 0) || p.approved_count !== p.item_count;
}

export const draftNext = "Draft saved. Check that the record is current and approved, then rebuild the package to download it.";

/** Only controls the automatic download after building. The server decides release. */
export function offerPackageDownload(record: CostDecisionGovernance | null | undefined, saved: boolean): boolean {
  return record?.is_stale === false && currentlyApproved(record) && (!record.user_disposition || saved);
}

export function singlePartPackage(id: string, filename: string, cadFor: string | null) {
  return { decisionIds: [id], title: `RFQ package - ${filename}`, includeRawCad: !!id && cadFor === id };
}

type RawCad = RfqPackageDetail["items"][number]["raw_cad"];

/** The build only checks availability. The download reads the bytes later and may omit a file. */
export function builtCad(raw: RawCad) {
  if (raw?.reason === "too_large") return CAD_TOO_LARGE;
  if (raw?.reason === "not_kept") return NOT_FOUND;
  if (raw?.reason === "not_requested") return "No CAD requested.";
  if (raw?.included === true) return "CAD available at build time.";
  return raw?.included === false ? unavailable(raw.reason) : UNCONFIRMED;
}

export function omittedCad(raw: RawCad) {
  if (raw?.reason === "too_large" || raw?.reason === "not_kept") {
    return `${builtCad(raw)} CAD omitted. Attach it separately if needed.`;
  }
  return `${unavailable(raw?.reason)} Verify the source file before sending.`;
}

type Receipt = Pick<RfqPackageSummary, "raw_cad_included" | "metadata" | "warnings"> & { items?: { raw_cad?: RawCad }[] };

export function cadNotice(pkg: Receipt) {
  const raw = pkg.items?.length === 1 ? pkg.items[0].raw_cad : null;
  const warning = pkg.warnings?.some(w => w.code === "raw_cad_unavailable");
  if (raw?.included === false && raw.reason !== "not_requested") return omittedCad(raw);
  if (warning || (pkg.metadata?.raw_cad_requested === true && pkg.raw_cad_included === false)) {
    return pkg.raw_cad_included ? "Some requested CAD files were unavailable. Review the package before sending."
      : "Requested CAD unavailable. Review the package before sending.";
  }
  if (pkg.raw_cad_included) return "CAD available at build time. Check the ZIP before sending. A missing file leaves a cad-not-included.txt notice in its folder.";
  if (raw?.reason === "not_requested" || pkg.metadata?.raw_cad_requested === false) return "No CAD requested.";
  return `${UNCONFIRMED} Check the ZIP before sending.`;
}
