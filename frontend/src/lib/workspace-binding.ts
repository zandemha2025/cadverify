export const ACCOUNT_HEADER = "X-ScaleCAD-Account-ID";
export const WORKSPACE_HEADER = "X-ScaleCAD-Workspace-ID";

export function accountHeaders(userId: number): Record<string, string> {
  if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error("Sign in again to confirm your account.");
  return { [ACCOUNT_HEADER]: String(userId) };
}

export const WORKSPACE_CHANGED = "scalecad:workspace-changed";
export const UNCONFIRMED_WORKSPACE = "We couldn’t confirm the active workspace. No file was sent. Reopen Home and try again.";

// Sign-in challenges can run before a workspace exists. Only these
// authenticated settings routes accept a tab's expected identity.
const sessionPaths = new Set([
  "/api/auth/me/usage",
  "/api/auth/password/initialize",
  "/api/auth/two-step/status",
  "/api/auth/two-step/enrol",
  "/api/auth/two-step/enrol-confirm",
  "/api/auth/two-step/disable",
  "/api/auth/two-step/recovery-codes",
  "/api/auth/two-step/org",
  "/api/auth/two-step/sign-out-others",
]);

type RequestFn = (path: string, init?: RequestInit) => Promise<Response>;

// Individual operations can return 401 or 403 even for a valid session.
// The API sends a code directly. The proxy and tenant ingress wrap it in detail.
type EndReason = "session" | "company";
async function sessionRefusal(response: Response, accountRead: boolean): Promise<EndReason | null> {
  if (accountRead && response.status === 401) return "session";
  try {
    const body = await response.clone().json();
    const code = body?.code ?? body?.detail?.code;
    if (response.status === 403) {
      if (code === "oidc_mfa_required") return "company";
      return code === "account_deactivated" ? "session" : null;
    }
    return code === "dashboard_auth_required" || code === "auth_missing" || code === "session_revoked" ? "session" : null;
  } catch {
    return null;
  }
}

// The shell changes organizations by reloading the page. Until then, a fresh
// session cookie or another tab's switch must never redirect a pending upload.
export function workspaceBinding(
  onChange: () => void,
  send: RequestFn = (path, init) => fetch(path, init),
  origin = typeof window === "undefined" ? "https://app.invalid" : window.location.origin,
) {
  function firstPartyPath(path: string) {
    try {
      const url = new URL(path, origin);
      if (url.origin !== origin) return null;
      return url.pathname.startsWith("/api/proxy/") || sessionPaths.has(url.pathname) ? url.pathname : null;
    } catch {
      return null;
    }
  }
  const refuse = () => Response.json({
    code: "workspace_changed",
    message: "Your workspace changed. Reopen Home and check your account before continuing.",
  }, { status: 409, headers: { "X-ScaleCAD-Workspace-Changed": "1", "Cache-Control": "no-store" } });
  let account: number | undefined;
  let organization: string | undefined;
  let changed: "workspace" | EndReason | null = null;
  function stop(reason: "workspace" | EndReason = "workspace") {
    if (!changed) {
      changed = reason;
      account = undefined;
      organization = undefined;
      onChange();
    }
    return false;
  }

  function bind(userId: number, org: string) {
    if (changed) return false;
    if (!Number.isSafeInteger(userId) || userId <= 0 || !org.trim()) return stop();
    if (account !== undefined && (account !== userId || organization !== org)) return stop();
    account = userId;
    organization = org;
    return true;
  }

  const request: RequestFn = async (path, init) => {
    const pathname = firstPartyPath(path);
    if (!pathname) return send(path, init);
    if (changed) return refuse();
    const accountRead = (init?.method ?? "GET").toUpperCase() === "GET" &&
      (pathname === "/api/proxy/orgs" || pathname === "/api/auth/me/usage");
    if (account !== undefined && organization !== undefined) {
      const headers = new Headers(init?.headers);
      if ((headers.has(ACCOUNT_HEADER) && headers.get(ACCOUNT_HEADER) !== String(account)) ||
          (headers.has(WORKSPACE_HEADER) && headers.get(WORKSPACE_HEADER) !== organization)) {
        stop();
        return refuse();
      }
      headers.set(ACCOUNT_HEADER, String(account));
      headers.set(WORKSPACE_HEADER, organization);
      init = { ...init, headers };
    } else if (!accountRead) {
      return send(path, init);
    }
    const res = await send(path, init);
    init?.signal?.throwIfAborted();
    if (changed) return refuse();
    if (res.status === 401 || res.status === 403) {
      const denied = await sessionRefusal(res, accountRead);
      init?.signal?.throwIfAborted();
      if (!changed && denied) {
        stop(denied);
        return res;
      }
    }
    if (res.status === 409 && res.headers.get("x-scalecad-workspace-changed") === "1") stop();
    return changed ? refuse() : res;
  };

  const required: RequestFn = async (path, init) => {
    if (changed || !organization || !firstPartyPath(path)) return refuse();
    return request(path, init);
  };

  async function confirmUpload(): Promise<boolean> {
    if (changed || !organization) return false;
    try {
      // This request contains no filename, hash or bytes. Each subsequent
      // CAD request checks the same account and organization again.
      const response = await request("/api/proxy/orgs", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
      if (response.status === 401 || response.status === 403) return stop();
      if (!response.ok) return false;
      const data = await response.json();
      if (!data || typeof data.active_org_id !== "string" || !Array.isArray(data.organizations)) return false;
      if (data.active_org_id !== organization) return stop();
      const active = data.organizations.filter((o: { is_active?: boolean } | null) => o?.is_active === true);
      if (active.length !== 1 || active[0].org_id !== organization) return false;
      if (!["admin", "member"].includes(active[0].org_role)) return stop();
      // A new restriction can take effect while a picker is open. A pause
      // can lift again without a change of account or organization.
      if (data.account_can_write === false) return stop();
      return data.account_can_write === true && data.upload_mode === "standard" && !changed;
    } catch {
      return false;
    }
  }
  function identity() {
    if (changed || account === undefined || organization === undefined) return null;
    return { userId: account, orgId: organization };
  }
  return {
    bind, identity, stop, request, required, confirmUpload,
    sessionEnded: () => changed === "session" || changed === "company",
    companySignInRequired: () => changed === "company",
  };
}

export const browserWorkspace = workspaceBinding(() => window.dispatchEvent(new Event(WORKSPACE_CHANGED)));
export const workspaceFetch = browserWorkspace.request;
export const workspaceFetchRequired = browserWorkspace.required;
