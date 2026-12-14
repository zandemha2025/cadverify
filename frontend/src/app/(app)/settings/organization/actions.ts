"use server";
/**
 * Org-admin settings server actions.
 *
 * Every call is same-rails as keys/actions.ts: read the httpOnly `dash_session`
 * cookie and forward it server-side to the backend (`backendUrl`). Org-admin
 * RBAC is enforced by the backend (`require_org_role`) — these actions never
 * fabricate authorization. Reads return plain data; mutations return a
 * discriminated `{ ok }` result so callers surface the backend's real error
 * (e.g. last-admin protection, duplicate SAML mapping) honestly instead of
 * crashing the route.
 */
import { actionHeaders, workspaceChanged, type ActionWorkspace } from "@/components/v4/account/action-workspace";
import { getSessionToken } from "@/lib/session";
import { revalidatePath } from "next/cache";
import { backendUrl, backendOrigin } from "@/lib/api-base";
import { publicApiOrigin } from "@/lib/public-api";
import { getSessionOrganizationAccess } from "@/lib/dal";
import type { OrganizationAccess, OrganizationRole } from "@/lib/organization-access";

export type { OrganizationAccess, OrganizationSummary } from "@/lib/organization-access";

const ORG_SETTINGS_PATH = "/settings/organization";

async function authed(path: string, init?: RequestInit, expected?: ActionWorkspace) {
  // Legacy settings have no V4 shell. A supplied binding must never be silently omitted.
  const identity = expected === undefined ? {} : actionHeaders(expected);
  if (!identity) return new Response(null, { status: 409, headers: { "x-scalecad-workspace-changed": "1" } });
  const dash = await getSessionToken();
  if (!dash) return new Response(null, { status: 401 });
  return fetch(backendUrl(path), {
    ...init,
    headers: { ...(init?.headers || {}), ...identity, Cookie: `dash_session=${dash}` },
    cache: "no-store",
  });
}

/** Pull a human-readable message out of a FastAPI error body (detail may be a
 *  string or a structured `{ message }` object). */
async function failure(res: Response, fallback: string) {
  if (res.status === 409 && res.headers.get("x-scalecad-workspace-changed") === "1") return workspaceChanged;
  const body = await res.json().catch(() => null);
  const detail = body?.detail ?? body?.message ?? null;
  const error = typeof detail === "string" ? detail : typeof detail?.message === "string" ? detail.message : `${fallback} (${res.status})`;
  return { ok: false, error } as const;
}

// ── types ─────────────────────────────────────────────────────────────────────
export type OrgRole = OrganizationRole;

export type Member = {
  user_id: number;
  email: string;
  is_active: boolean;
  org_role: OrgRole;
  joined_at: string | null;
};

export type Invite = {
  id: number;
  email: string;
  role: OrgRole;
  status: "pending" | "accepted" | "expired" | "revoked";
  expires_at: string | null;
  accepted_at: string | null;
  created_at: string | null;
};

export type SamlMapping = {
  id: number;
  attribute_name: string;
  group_value: string;
  org_role: OrgRole;
  created_at: string | null;
};

export type HealthDeep = {
  reachable: boolean;
  status: string; // "ok" | "degraded" | "unreachable"
  httpStatus: number | null;
  version?: string;
  checks?: {
    postgres?: { ok: boolean; error: string | null };
    redis?: {
      ok: boolean;
      expected: boolean;
      configured: boolean;
      error: string | null;
    };
    worker?: {
      state: string;
      heartbeat_age_seconds: number | null;
      stale_threshold_seconds: number;
      strict: boolean;
    };
    queue?: { depth: number | null; name: string };
  };
};

export type SsoStatus = {
  backendOrigin: string;
  /** The deployment's public API address (API_ORIGIN), or null when it has none. */
  publicOrigin: string | null;
  saml: {
    state: "reachable" | "not_enabled" | "misconfigured" | "unknown";
    httpStatus: number | null;
  };
  oidc: {
    state: "reachable" | "not_enabled" | "misconfigured" | "unknown";
    httpStatus: number | null;
  };
  urls: {
    samlAcs: string;
    samlMetadata: string;
    samlLogin: string;
    oidcLogin: string;
    oidcCallback: string;
    scimBase: string;
  };
};

export type ActionResult<T = unknown> =
  | { ok: true; data?: T }
  | { ok: false; error: string; workspaceChanged?: true };

// ── reads ──────────────────────────────────────────────────────────────────────
export async function getOrganizationAccess(): Promise<OrganizationAccess | null> {
  return getSessionOrganizationAccess();
}

async function readOrganizationList<T>(path: string, key: string): Promise<T[] | null> {
  try {
    const r = await authed(path);
    if (!r.ok) return null;
    const body = await r.json();
    return Array.isArray(body?.[key]) ? body[key] : null;
  } catch {
    return null;
  }
}

export async function listMembers(): Promise<Member[] | null> {
  return readOrganizationList("/api/v1/orgs/members", "members");
}

export async function listInvites(): Promise<Invite[] | null> {
  return readOrganizationList("/api/v1/orgs/invites", "invites");
}

export async function listSamlMappings(): Promise<SamlMapping[] | null> {
  return readOrganizationList("/api/v1/orgs/saml/group-mappings", "mappings");
}

/** `/health/deep` is NOT under `/api/v1` — probe it directly and degrade
 *  gracefully. A 503 is a real, expected state (degraded) — read the body. */
export async function getHealthDeep(): Promise<HealthDeep> {
  try {
    const res = await fetch(backendUrl("/health/deep"), { cache: "no-store" });
    const body = await res.json().catch(() => null);
    if (!body) {
      return { reachable: false, status: "unreachable", httpStatus: res.status };
    }
    return {
      reachable: true,
      status: body.status ?? (res.ok ? "ok" : "degraded"),
      httpStatus: res.status,
      version: body.version,
      checks: body.checks,
    };
  } catch {
    return { reachable: false, status: "unreachable", httpStatus: null };
  }
}

/** SSO/SCIM read-only status. The URLs are the API's IdP-facing endpoints an
 *  admin hands to their IdP, at the deployment's PUBLIC API address (API_ORIGIN,
 *  the address the API itself uses for its callbacks), never the internal one
 *  this server calls; with no public address they are paths only. Base SSO
 *  enablement is deploy-level (AUTH_MODE + IdP env). SAML gets a genuine reachability probe via the unauthenticated SP
 *  metadata route (no egress, no cookies). OIDC uses its local-only status route,
 *  which validates coordinates without contacting the external IdP. */
export async function getSsoStatus(): Promise<SsoStatus> {
  const origin = backendOrigin();
  let samlState: SsoStatus["saml"]["state"] = "unknown";
  let samlHttp: number | null = null;
  let oidcState: SsoStatus["oidc"]["state"] = "unknown";
  let oidcHttp: number | null = null;
  try {
    const res = await fetch(`${origin}/auth/saml/metadata`, {
      cache: "no-store",
      redirect: "manual",
    });
    samlHttp = res.status;
    if (res.ok) samlState = "reachable";
    else if (res.status === 404) samlState = "not_enabled";
    else samlState = "misconfigured";
  } catch {
    samlState = "unknown";
  }
  try {
    const res = await fetch(`${origin}/auth/oidc/status`, {
      cache: "no-store",
      redirect: "manual",
    });
    oidcHttp = res.status;
    if (res.ok) oidcState = "reachable";
    else if (res.status === 404) oidcState = "not_enabled";
    else oidcState = "misconfigured";
  } catch {
    oidcState = "unknown";
  }
  const pub = publicApiOrigin();
  const base = pub ?? "";
  return {
    backendOrigin: origin,
    publicOrigin: pub,
    saml: { state: samlState, httpStatus: samlHttp },
    oidc: { state: oidcState, httpStatus: oidcHttp },
    urls: {
      samlAcs: `${base}/auth/saml/acs`,
      samlMetadata: `${base}/auth/saml/metadata`,
      samlLogin: `${base}/auth/saml/login`,
      oidcLogin: `${base}/auth/oidc/login`,
      oidcCallback: `${base}/auth/oidc/callback`,
      scimBase: `${base}/scim/v2`,
    },
  };
}

// ── mutations ────────────────────────────────────────────────────────────────
export async function switchOrganization(orgId: string, expected?: ActionWorkspace): Promise<ActionResult<{ orgId: string }>> {
  const r = await authed("/api/v1/orgs/switch", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ org_id: orgId }),
  }, expected);
  if (!r.ok) return failure(r, "Could not switch organization");
  const body = await r.json().catch(() => ({}));
  if (body?.org_id !== orgId) {
    return { ok: false, error: "The server did not confirm the selected organization." };
  }
  revalidatePath("/", "layout");
  revalidatePath(ORG_SETTINGS_PATH);
  return { ok: true, data: { orgId } };
}

export async function createInvite(
  email: string,
  role: OrgRole,
  expected?: ActionWorkspace
): Promise<ActionResult<{ accept_link: string; emailed: boolean }>> {
  const r = await authed("/api/v1/orgs/invites", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, role }),
  }, expected);
  if (!r.ok) return failure(r, "Could not create invite");
  const body = await r.json().catch(() => ({}));
  revalidatePath(ORG_SETTINGS_PATH);
  return {
    ok: true,
    data: { accept_link: body.accept_link ?? "", emailed: !!body.emailed },
  };
}

export async function revokeInvite(inviteId: number, expected?: ActionWorkspace): Promise<ActionResult> {
  const r = await authed(`/api/v1/orgs/invites/${inviteId}`, { method: "DELETE" }, expected);
  if (!r.ok) return failure(r, "Could not revoke invite");
  revalidatePath(ORG_SETTINGS_PATH);
  return { ok: true };
}

export async function removeMember(userId: number, expected?: ActionWorkspace): Promise<ActionResult> {
  const r = await authed(`/api/v1/orgs/members/${userId}`, { method: "DELETE" }, expected);
  if (!r.ok) return failure(r, "Could not remove member");
  revalidatePath(ORG_SETTINGS_PATH);
  return { ok: true };
}

export async function createSamlMapping(
  attributeName: string,
  groupValue: string,
  orgRole: OrgRole,
  expected?: ActionWorkspace
): Promise<ActionResult> {
  const r = await authed("/api/v1/orgs/saml/group-mappings", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      attribute_name: attributeName,
      group_value: groupValue,
      org_role: orgRole,
    }),
  }, expected);
  if (!r.ok) return failure(r, "Could not add mapping");
  revalidatePath(ORG_SETTINGS_PATH);
  return { ok: true };
}

export async function deleteSamlMapping(mappingId: number, expected?: ActionWorkspace): Promise<ActionResult> {
  const r = await authed(`/api/v1/orgs/saml/group-mappings/${mappingId}`, {
    method: "DELETE",
  }, expected);
  if (!r.ok) return failure(r, "Could not delete mapping");
  revalidatePath(ORG_SETTINGS_PATH);
  return { ok: true };
}
