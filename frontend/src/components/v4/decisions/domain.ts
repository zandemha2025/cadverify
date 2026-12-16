export const seats = ["engineering", "quality", "purchasing"] as const;
export const actions = ["read", "write", "admin", "release", ...seats] as const;
export const states = ["draft", "blocked", "reviewed", "expired", "superseded"] as const;
export const reasons = {
  draft: "No calculation",
  superseded: "Requirements changed",
  expired: "Expired",
  reference: "Reference only",
  design: "Design release missing",
  route: "Route unavailable",
  withdrawn: "Review withdrawn",
  rejected: "Review rejected",
  authority: "Authority ended",
  approval: "Awaiting approval",
  quality: "Inspection evidence",
  reviewed: "Reviews complete",
  integrity: "Check source",
};
export type Seat = (typeof seats)[number];
export type Action = (typeof actions)[number];
export type State = (typeof states)[number];
export type Design = {
  source: string;
  part_number: string;
  revision: string;
  iteration: string;
  configuration: string;
  units: "mm" | "inch";
  lifecycle: "released" | "draft";
  evidence: string;
  representation: string;
  valid_from: string;
  valid_to: string | null;
};
export type Requirements = {
  quality?: { lot: string; specification: string };
  fabrication?: {
    shop_process: string;
    inspection: string;
    breakdown_sha256: string;
    assembly_sha256: string;
    lot: number;
    breakdown?: Worksheet;
  };
  quantity?: number;
  annual_volume?: number;
  process?: string;
  material?: string;
  grade?: string;
  tolerance_class?: string;
  source_revision?: string;
  sensitivity?: string;
  due_date?: string;
  assignee?: number;
  valid_from?: string;
  valid_to?: string;
  parent_assembly?: string;
  units_per_parent?: number;
  bom_roots_per_year?: number;
  demand_year?: number;
  demand_basis?: string;
  part_specs?: Record<string, unknown>;
  service_environment?: Record<string, unknown>;
  buy_price?: { usd_each?: number };
};
export type Estimate = {
  process: string;
  quantity: number;
  material?: string;
  unit_cost_usd?: number | null;
  batch_cost_usd?: number | null;
  dfm_ready?: boolean;
  dfm_blockers?: string[];
  dfm_verdict?: string;
  notes?: string[];
  assumptions?: string[];
  exclusions?: string[];
  calculated_at?: string;
  engine_version?: string;
  spec_excluded?: boolean;
  route_complete?: boolean;
  missing_operations?: string[];
  operation_scope?: {
    output: "finished_part" | "near_net_blank";
    included: string[];
    required: string[];
    material_class: string;
    grade: string;
    tolerance_class: string;
    machine_envelope: string;
    rate_sha256: string;
    sources: Record<string, string>;
  };
};
type InspectionEvidence = {
  required: boolean;
  status: "not_required" | "unresolved" | "held" | "missing" | "current";
  blocked: boolean;
  reason: string | null;
  evidence_sha256: string | null;
};

export function inspectionBlocksApproval(frozen?: InspectionEvidence, current?: InspectionEvidence) {
  if (frozen?.blocked || current?.blocked) return true;
  if (!frozen?.required && !current?.required) return false;
  return (
    frozen?.status !== "current" ||
    current?.status !== "current" ||
    !validHash(current.evidence_sha256) ||
    current.evidence_sha256 !== frozen.evidence_sha256
  );
}

export type Snapshot = {
  quality?: InspectionEvidence;
  inputs: { process?: string; quantity?: number };
  result: { estimates?: Estimate[] };
  reference_only?: boolean;
  engine_version?: string;
  requirements?: Requirements;
  source_revision?: string;
  design?: Design;
  policy_version?: number;
};
export type Review = {
  grant_id: string;
  sequence: number;
  snapshot_hash: string;
  id: string;
  actor: number;
  seat: Seat;
  action: "approve" | "reject" | "withdraw";
  reason: string;
  created_at: string;
  valid_until: string | null;
  exception_scope: string | null;
};
export type Decision = {
  quality?: InspectionEvidence;
  id: string;
  snapshot_hash: string;
  version: number;
  snapshot?: Snapshot;
  status: State;
  created_at: string;
  author: number;
  missing_seats: Seat[];
  blockers: string[];
  release_ready: boolean;
  reviews?: Review[];
  review_change_at?: string | null;
};
export type Usage = {
  id: string;
  org_id: string;
  design_id: string;
  mesh_hash: string;
  design: Design;
  program: string;
  site: string;
  duty: string;
  variant: string;
  occurrence: string;
  version: number;
  requirements: Requirements;
  requirements_hash: string;
  active: boolean;
  source_time: string;
  source: string;
  owner: number;
  owner_label: string;
  author: number;
  due_date: string | null;
  assignee: number;
  permissions: Action[];
  permissions_change_at?: string | null;
  review_authority?: Partial<Record<Seat, { id: string; expires_at: string | null }>>;
  decision: Decision | null;
  assignee_label?: string;
  estimate?: Estimate | null;
  price_reason?: string;
  status: State;
  reason: string;
  reason_code: keyof typeof reasons;
  next_action: string;
  blockers: string[];
};
export type Grant = {
  grantor: number;
  revoke_reason?: string;
  id: string;
  user_id: number;
  api_key_id?: number;
  action: Action;
  reason: string;
  expires_at: string | null;
  revoked_at: string | null;
  valid_from: string;
};
export type History = {
  grants: Grant[];
  decisions: (Decision & { historical_estimate: (Estimate & { unit_cost_usd: number }) | null })[];
  requirements: {
    version: number;
    requirements: Requirements;
    requirements_hash: string;
    author: number;
    created_at: string;
  }[];
};
export type Member = { user_id: number; label: string; role: string };
export type Queue = { items: Usage[]; count: number };

const validDay = (v: string) =>
  /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
export function validHash(s?: string | null): s is string {
  return typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
}
export function safeId(id: string | null) {
  return id && /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : null;
}
export function queueQuery(source: string) {
  const from = new URLSearchParams(source),
    to = new URLSearchParams();
  const one = (key: string) => (from.getAll(key).length === 1 ? (from.get(key)?.trim() ?? "") : "");
  if (validHash(one("part"))) to.set("mesh_hash", one("part"));
  for (const k of ["program", "site"]) {
    const v = one(k);
    if (v && v.length <= 160) to.set(k, v);
  }
  if (/^[1-9]\d{0,9}$/.test(one("owner"))) to.set("owner", one("owner"));
  if (validDay(one("due_before"))) to.set("due_before", one("due_before"));
  if (states.some((s) => s === one("status"))) to.set("status", one("status"));
  if (Object.hasOwn(reasons, one("reason"))) to.set("reason", one("reason"));
  if (actions.some((a) => a === one("role"))) to.set("role", one("role"));
  return to.toString();
}

export function localDay(now = new Date()) {
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
}

export function dueLabel(value?: string | null, today = localDay()) {
  if (!value || !validDay(value)) return "No due date";
  const days = (Date.parse(value) - Date.parse(today)) / 86_400_000;
  if (days === 0) return "Due today";
  if (days === 1) return "Due tomorrow";
  if (days < 0) return -days + " day" + (days === -1 ? "" : "s") + " overdue";
  return "Due " + formatDay(value);
}
export function formatDay(value?: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return "Unknown date";
  return new Date(value).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: validDay(value) ? "UTC" : undefined,
  });
}
export function stamp(value: string) {
  if (!Number.isFinite(Date.parse(value))) return "Unknown time";
  return new Date(value).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "long" });
}
/** A local wall clock can have zero or two corresponding instants during a DST change.
 * Use UTC for delegated authority deadlines so all three seats mean the same instant. */
export function utcInput(value: FormDataEntryValue | null) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return null;
  const ms = Date.parse(value + "Z");
  if (!Number.isFinite(ms)) return null;
  const iso = new Date(ms).toISOString();
  return iso.startsWith(value) ? iso : null;
}
export function age(ts: string, at = Date.now()) {
  const since = at - Date.parse(ts);
  if (!Number.isFinite(since) || since < -60000) return "Check source time";
  if (since < 60_000) return "Just now";
  if (since < 3_600_000) return Math.floor(since / 60_000) + " min ago";
  if (since < 86_400_000) return Math.floor(since / 3_600_000) + " h ago";
  return Math.floor(since / 86_400_000) + " d ago";
}
const currencies = new Set(Intl.supportedValuesOf("currency"));
export function exactMoney(value: number | string | null | undefined, currency: string) {
  if (value == null || !/^-?\d+(?:\.\d+)?$/.test(String(value)) || !currencies.has(currency)) return "—";
  // Preserve monetary text as an exact decimal through Intl, even above 2^53.
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(value as number | `${number}`);
}
export function routeDiagnostics(snapshot?: Snapshot | null) {
  if (!snapshot || snapshot.reference_only) return null;
  const route = snapshot.result.estimates?.find(
    (row) => row.quantity === snapshot.inputs.quantity && row.process === snapshot.inputs.process,
  );
  if (!route) return null;
  const { dfm_blockers, missing_operations, operation_scope } = route;
  return { dfm_blockers, missing_operations, operation_scope };
}
export function requiredInputs(r: Requirements) {
  return [
    !r.quantity && "quantity",
    !r.process && "process",
    !r.material && "material",
    !r.tolerance_class && "tolerance",
  ].filter(Boolean);
}
export const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replaceAll("_", " ");
export function explain(status: number, payload: { detail?: unknown; message?: unknown } | null) {
  if (status === 401) return "Sign in again to continue. Your unsaved changes are still on this page.";
  if (status === 403) return "You do not have permission for this action. Contact the organization administrator.";
  if (status === 404) return "This record is unavailable or you no longer have access.";
  if (status === 429) return "Too many requests. Wait before trying again.";
  if (status >= 500) return "ScaleCAD could not finish the request. Check the latest record before trying again.";
  const detail = payload?.detail ?? payload?.message;
  if (Array.isArray(detail)) {
    const items = detail.slice(0, 4).map((x) => {
      const label = Array.isArray(x?.loc) ? String(x.loc.at(-1)) : "field";
      return titleCase(label) + " — " + (typeof x?.msg === "string" ? x.msg : "check the value");
    });
    if (items.length) return items.join(". ");
  }
  if (typeof detail === "string" && detail.trim()) return detail.slice(0, 500);
  if (status === 409) return "This record changed. Review the latest version before saving.";
  return "Check the required fields and try again.";
}

export const components = [
  "material",
  "cutting",
  "fit_up",
  "joining",
  "consumables",
  "finishing",
  "inspection_cost",
  "overhead",
] as const;
export type Worksheet = Record<string, string>;

export function worksheetTotal(costs: Worksheet) {
  let total = BigInt(0);
  for (const label of components) {
    const amount = costs[label];
    if (!/^[0-9]{1,10}(\.[0-9]{1,6})?$/.test(amount)) return null;
    const [dollars, micros = ""] = amount.split(".");
    const units = BigInt(dollars + micros.padEnd(6, "0"));
    if (!units && label !== "finishing" && label !== "overhead") return null;
    total += units;
  }
  const digits = String(total).padStart(7, "0");
  return digits.slice(0, -6) + "." + digits.slice(-6);
}

/** Same eight exact USD strings and sorted-ASCII digest as supplier_inbox.digest. */
export async function worksheet(costs: Worksheet) {
  const total = worksheetTotal(costs);
  if (!total) return null;
  const data = JSON.stringify(costs, [...components].sort());
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data)));
  return {
    total,
    hash: Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join(""),
  };
}
