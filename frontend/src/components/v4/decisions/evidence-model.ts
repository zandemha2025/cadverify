import { R } from "../routes";
import { supplier } from "./sourcing-model";

export const registerPath = supplier + "/register",
  fitsPath = supplier + "/fits";
export const entryUrl = (usage: string, invitation?: string) =>
  R.ledger +
  "?entry=" +
  encodeURIComponent(usage) +
  (invitation ? "&invitation=" + encodeURIComponent(invitation) : "");
export const receiptUrl = (id: string) => R.ledger + "?receipt=" + encodeURIComponent(id);
export type Stage = {
  id: string;
  counts: Record<string, number>;
  submitted: number;
  file_sha256: string;
  mapping_sha256: string;
  rows: Array<{ line: number; reference: string | null; errors: string[]; status: string; evidence_id?: string }>;
};
export type Evidence = {
  id: string;
  reference: string;
  kind: string;
  usage_id: string;
  usage_version: number;
  corrects?: string;
  site: string;
  revision: string;
  process: string;
  material: string;
  currency: string;
  amount: string;
  unit: string;
  quantity: number;
  price: string;
  fx?: { as_of: string; source: string; usd_rate: string; valid_through?: string | null } | null;
  all_in_usd: string | null;
  weldment?: Record<string, string | number> | null;
  quantity_accepted?: number;
  quantity_quoted?: number;
  quantity_ordered?: number;
  quantity_received?: number;
  quantity_invoiced?: number;
  measurements?: Record<string, string | null> | null;
  supplier_group: string;
  source_doc_sha256: string;
  drawing_sha256: string;
  spec_revision: string;
  permission_ref: string;
  valid_until: string;
  quoted_at: string;
  purposes: string[];
  split: string;
  eligible: boolean;
  status: string;
  exclusions: string[];
  fingerprint: string;
  own_receipt: boolean;
  may_review: boolean;
  may_write: boolean;
  review_history: Array<{ actor: number; decision: string; reason: string; at: string }>;
};
export type Register = { records: Evidence[]; counts: Record<string, number> };
export type Fit = {
  id: string;
  status: string;
  fingerprint: string;
  process: string;
  model_version: string;
  may_review: boolean;
  independent_cad_count: number;
  factor: string | null;
  inputs: Array<{ id: string; usage: string; baseline: string; actual: string; fingerprint: string }>;
  reason: string;
  reviewed_at: string | null;
  reviewed_by: number | null;
  history?: Array<{ decision: "approve" | "rollback"; actor: number | null; at: string }>;
  hold_reason?: string | null;
};
type Adjustment = {
  id: string;
  status: "active" | "held" | "superseded" | "undone";
  sources_current: boolean;
  applied_at: string;
  undone_at: string | null;
  factors: Record<string, { hours: number | null; cost: number | null }>;
};
type AdjustedRoute = {
  process: string | null;
  quantity: number | null;
  link: "recorded" | "conflict" | "unresolved" | "measured" | "summary_only";
  adjustment_id: string | null;
};
export type Impact = {
  promotion_blockers: string[];
  legacy: {
    fingerprint: string;
    bundle: { status: string; costable_jobs?: number; held_out?: number };
    shop_adjustment?: { status: "active" | "held" | "absent" };
    shop_adjustments?: Adjustment[];
    sources: Record<string, number>;
    decisions: Array<{
      id: string;
      impact: string;
      stale: boolean;
      quarantined: boolean;
      pdf_count: number | null;
      calibrated_routes?: AdjustedRoute[];
    }>;
  };
};
export const jobFields: Record<string, string> = {
  setup_minutes_batch: "Setup minutes per batch",
  run_minutes_good_unit: "Run minutes per good unit",
  unattended_minutes: "Unattended machine minutes",
  labor_minutes: "Post-processing labor minutes",
  inspection_minutes: "Inspection minutes",
  secondary_minutes: "Secondary operation minutes",
  scrap_units: "Scrapped pieces",
  yield_fraction: "Yield (0 to 1)",
  delivered_days: "Days to delivery",
};

export const stageFields = [
  "quantity_quoted",
  "quantity_ordered",
  "quantity_received",
  "quantity_invoiced",
] as const;

export type Metric = {
  count: number;
  relative_count: number;
  interval_count: number;
  median_absolute: number | null;
  signed_bias: number | null;
  p90_absolute: number | null;
  interval_coverage: number | null;
};
export type Report = {
  actual_count?: number;
  missing_observations?: Record<string, number>;
  exclusion_rows?: Array<{ id: string; reasons: string[] }>;
  metrics: Record<string, Metric>;
  breakdown: Array<Metric & { group: string; value: string; metric: string }>;
  lots: Array<{
    id: string;
    basis: string;
    timing: string;
    snapshot_date: string | null;
    decision_id?: string;
    snapshot_hash?: string;
    source_doc_sha256?: string;
    missing_observations?: string[];
    source_date: string;
    model_version: string;
    observations: Array<{ metric: string; observed: string; estimated: string | null }>;
    fully_reconciled: boolean;
    difference: boolean;
    currency: string;
    quantities: Record<string, number | null>;
    lead_basis: string | null;
    tooling_once: string | null;
  }>;
  missing_predictions: Record<string, number>;
  exclusions: Record<string, number>;
};
export const statuses = {
  accepted: "Accept",
  needs_evidence: "Request evidence",
  rejected: "Reject",
  disputed: "Dispute",
  withdrawn: "Withdraw",
};
export function trainingCandidate(item: Evidence) {
  return (
    item.eligible &&
    item.may_write &&
    item.kind === "actual" &&
    item.process !== "weldment_fab" &&
    item.split === "development" &&
    item.purposes.includes("training")
  );
}
