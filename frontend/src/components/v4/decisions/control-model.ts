import { titleCase } from "./domain";

export type Review = {
  admin_seats: string[];
  max_delegation_days: number;
  max_approval_days: number | null;
  separate_grantor: boolean;
  separate_releaser: boolean;
};

export type Evidence = {
  kind: string;
  processor: string;
  classification: string;
  region: string;
  key_owner: string;
  access: string;
  disposal: string;
  contract_ref: string;
  evidence_date: string;
  valid_until: string | null;
  decision: "allowed" | "unknown" | "forbidden";
};
export type Profile = {
  legal_owner_id: number;
  named_only_programs?: string[];
  mode: "standard" | "restricted";
  region: string | null;
  incident_hold: boolean;
  identity: "local" | "oidc_mfa";
  recovery_admin_id: number | null;
  max_key_days: number | null;
  versions: Record<"web" | "api" | "worker" | "schema", string> | null;
  inventory: Evidence[];
  review: Review;
};
export type Hold = {
  id: string;
  reason: string;
  resource: string | null;
  created_at: string;
  owner_id: number;
  released_at: string | null;
  release_reason: string | null;
};
export type Policy = {
  version: number;
  profile: Partial<Profile> & { review: Review };
  classes: string[];
  retention: Record<string, { days: number; method: string }>;
  inventory: { kind: string; purpose: string; decision: string; evidence_date: string | null }[];
  holds: Hold[];
  events_count: number;
  blockers: string[];
};
export type Delivery = { id: string; digest: string; count: number; created_at: string };
export type Admin = {
  organization: string;
  actor: number;
  oidc_mfa: boolean;
  administrators: { id: number; label: string | null }[];
  truncated: boolean;
  region: string | null;
  dedicated_restrictions: boolean;
  key_available: boolean;
  capacity: { state: "off" | "invalid" } | { state: "enabled"; slots: number; memory_mib: number };
  processors_enabled: string[];
  pending: Delivery | null;
};
export type Context = {
  policy: Policy;
  admin: Admin;
  owner: boolean;
  path: (route?: string) => string;
  done: (message: string) => void;
};
export type Page<T> = { items: T[]; has_more: boolean };

export function explainBlocker(value: string) {
  const [key, kind] = value.split(":");
  switch (key) {
    case "release_versions":
      return "Record release evidence for all four components.";
    case "deployment_region":
      return "Match the requested region to the configured deployment region.";
    case "incident_hold":
      return "An incident pause is in force.";
    case "retention":
      return "Set retention for " + kind + ".";
    case "expiry":
      return titleCase(kind) + " needs current evidence and an end date.";
    case "unresolved":
      return titleCase(kind) + " needs a processing decision.";
    case "forbidden":
      return titleCase(kind) + " is required for this workflow and marked forbidden.";
    case "region":
      return titleCase(kind) + " uses a different region.";
    default:
      return titleCase(value);
  }
}

export function member(admin: Admin, id?: number | null) {
  if (!id) return "Unassigned";
  const user = admin.administrators.find((m) => m.id === id);
  return (user?.label || "Member") + " · " + id;
}

export const days = (count: number) => count + (count === 1 ? " day" : " days");
