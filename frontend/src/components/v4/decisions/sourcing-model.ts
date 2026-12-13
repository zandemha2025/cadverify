import { R } from "../routes.ts";
import type { Worksheet } from "./domain";

export const supplier = "/supplier-evidence";
export const contactsPath = supplier + "/contacts";
export const sentPath = supplier + "/invitations";
export const inboxPath = supplier + "/inbox";
export const sentTab = R.sourcing + "?tab=sent";
export const contactTab = R.sourcing + "?tab=contacts";
export const readRequest = (id: string, buyer: boolean) =>
  R.sourcing + (buyer ? "?sent=" : "?received=") + encodeURIComponent(id);
export const sourceUsage = (id: string, previous?: string) =>
  R.sourcing + "?usage=" + encodeURIComponent(id) + (previous ? "&renew=" + encodeURIComponent(previous) : "");

export const rights = {
  preview: "View the requested line",
  reply: "Ask questions and submit a bid",
  zip: "Download the watermarked ZIP",
  cad: "Download the original CAD",
  price: "See the internal unit estimate",
  redistribute: "Redistribute the supplied material",
};
export const charges = {
  tooling: "Tooling",
  setup: "Setup",
  freight: "Freight",
  tax: "Taxes",
  inspection: "Inspection",
  minimum: "Minimum order surcharge",
};
export const receiptChargeFields = (Object.keys(charges) as (keyof typeof charges)[]).map((key) => ({
  key,
  label: charges[key],
  name: "charge_" + key,
}));
export function receiptCharges(data: FormData) {
  return Object.fromEntries(receiptChargeFields.map(({ key, name }) => [key, textField(data, name)]));
}
export type Permission = keyof typeof rights;
export type Contact = {
  id: string;
  recipient_id: number;
  verified_name: string;
  facility_id: string;
  supplier_group: string;
  contact_label: string;
  expires_at: string;
};
export type Invitation = {
  id: string;
  status: string;
  title: string;
  watermark: string;
  revision: string;
  expires_at: string;
  permissions: Permission[];
  facility_id: string;
  previous_id: string | null;
  manifest_sha256: string;
  usage_id?: string;
  usage_version?: number;
  decision_id?: string;
  snapshot_hash?: string;
  supplier_group?: string;
  recipient_id?: number;
};
export type Line = {
  line: number;
  name: string;
  quantity: number;
  material: string;
  process: string;
  specs: Record<string, unknown>;
  tolerance_class?: string;
  units?: string;
  fabrication?: {
    members: number;
    joints: number;
    shop_process: string;
    inspection: string;
    grade?: string;
  };
  cad: boolean;
  estimate?: { unit_cost_usd: string | number; quantity: number; process: string };
};
export type Preview = {
  invitation: Pick<
    Invitation,
    "title" | "watermark" | "permissions" | "expires_at" | "facility_id" | "revision" | "previous_id"
  >;
  parts: Line[];
  manifest_sha256: string;
};
type Scope = {
  process: string;
  quantity: number;
  revision: string;
  valid_until: string;
  charges: Record<keyof typeof charges, string> | null;
  fabrication?: { manifest_sha256: string; breakdown: Worksheet };
};
export type Offer = {
  id: string;
  version: number;
  amount: string;
  currency: string;
  lead_days: number;
  lead_basis: string | null;
  terms: string | null;
  submitted_at: string;
  scope?: Scope | null;
};
export type RequestDetail = {
  invitation: Invitation;
  parts: Line[];
  offers: Offer[];
  actions: Array<{
    id: string;
    message: string;
    action: string;
    submitted_at: string;
    expected_offer_id?: string;
  }>;
};
export type Transfer = {
  id: string;
  actor_id?: number;
  action: string;
  outcome: string;
  at: string;
  artifact_sha256?: string;
};
type Bid = { invitation: Invitation; offer: Offer | null };
export type Comparison = {
  as_of: string;
  groups: Array<{
    decision_id: string;
    currency: string;
    terms: string;
    lead_basis: string;
    bids: Array<Bid & { offer: Offer; total: string }>;
  }>;
  excluded: Array<Bid & { reasons: string[] }>;
};

export function canRespond(request: Invitation) {
  return ["open", "quoted", "disputed"].includes(request.status) && request.permissions.includes("reply");
}
export function sameContact(row: Invitation, contact: Contact) {
  return (
    contact.recipient_id === row.recipient_id &&
    contact.facility_id === row.facility_id &&
    contact.supplier_group === row.supplier_group
  );
}

export function textField(data: FormData, name: string) {
  return String(data.get(name) ?? "").trim();
}
export function fields(data: FormData, names: readonly string[]) {
  return Object.fromEntries(names.map((name) => [name, textField(data, name)]));
}
export function afterDays(days: number) {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 16);
}
