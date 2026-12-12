export const endpoint = "/quality/cases";
export const labels = {
  missing: "Certificate missing",
  pending: "Awaiting quality review",
  current: "Current certificate",
  exception: "Bounded exception",
  stale: "Revision changed",
  held: "Quality hold",
};
export type Status = keyof typeof labels;
export type Scope = {
  part: string;
  revision: string;
  requirements_hash: string;
  duty: string;
  process: string | null;
  site: string;
  lot: string;
  specification: string;
  quantity: number;
};
export type CaseItem = {
  id: string;
  version: number;
  usage_id: string;
  usage_version: number;
  scope: Scope;
  status: Status;
  recorded_at: string;
  eligible: boolean;
};
export type Certificate = Pick<Scope, "lot" | "site" | "quantity" | "specification"> & {
  reference: string;
  issuer: string;
  sha256: string;
  issued: string;
  expires: string;
  inspection_plan: string;
  inspected: string;
  characteristic: string;
  unit: string;
  samples: number;
  measured: string;
  lower: string;
  upper: string;
  first_article: string;
};
export type CaseDetail = CaseItem & {
  latest_version: number;
  historical: boolean;
  snapshot_sha256: string;
  integrity: boolean;
  submitted_by: number;
  reviewer: number | null;
  inspection_changed: boolean;
  inspection_at_record: CaseDetail["inspection"] | null;
  reasons: string[];
  reason: string;
  submission_reason: string;
  certificate: Certificate | null;
  exception: { quantity: number; expires: string } | null;
  decision: "accept" | "reject" | null;
  can_edit: boolean;
  can_review: boolean;
  can_accept: boolean;
  can_request_exception: boolean;
  inspection: {
    held: boolean;
    truncated: boolean;
    inspections: {
      sha256: string;
      certificate: string;
      disposition: string;
      unit: string;
      result: string;
      first_article: string;
      sample_count: string;
      characteristic: string;
      inspection_plan: string;
    }[];
  };
  history: { version: number; action: string; reason: string; actor: number; recorded_at: string }[];
};
