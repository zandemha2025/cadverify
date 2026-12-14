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

// The shell changes organizations by reloading the page. Until then, a fresh
// session cookie or another tab's switch must never redirect a pending upload.
export function workspaceBinding(
  onChange: () => void,
  send: RequestFn = (path, init) => fetch(path, init),
  origin = typeof window === "undefined" ? "https://app.invalid" : window.location.origin,
) {
  function firstParty(path: string) {
    try {
      const url = new URL(path, origin);
      return url.origin === origin && (url.pathname.startsWith("/api/proxy/") || sessionPaths.has(url.pathname));
    } catch {
      return false;
    }
  }
  const refuse = () => Response.json({
    code: "workspace_changed",
    message: "Your workspace changed. Reopen Home and check your account before continuing.",
  }, { status: 409, headers: { "X-ScaleCAD-Workspace-Changed": "1", "Cache-Control": "no-store" } });
  let account: number | undefined;
  let organization: string | undefined;
  let changed = false;
  function stop() {
    if (!changed) {
      changed = true;
      onChange();
    }
    return false;
  }

  function bind(userId: number, org: string) {
    if (!Number.isSafeInteger(userId) || userId <= 0 || !org.trim()) return stop();
    if (account !== undefined && (account !== userId || organization !== org)) return stop();
    account = userId;
    organization = org;
    return !changed;
  }

  const request: RequestFn = async (path, init) => {
    if (!firstParty(path) || account === undefined || organization === undefined) {
      return send(path, init);
    }
    if (changed) return refuse();
    const headers = new Headers(init?.headers);
    if ((headers.has(ACCOUNT_HEADER) && headers.get(ACCOUNT_HEADER) !== String(account)) ||
        (headers.has(WORKSPACE_HEADER) && headers.get(WORKSPACE_HEADER) !== organization)) {
      stop();
      return refuse();
    }
    headers.set(ACCOUNT_HEADER, String(account));
    headers.set(WORKSPACE_HEADER, organization);
    const res = await send(path, { ...init, headers });
    if (res.status === 409 && res.headers.get("x-scalecad-workspace-changed") === "1") stop();
    return changed ? refuse() : res;
  };

  const required: RequestFn = async (path, init) => {
    if (changed || !organization || !firstParty(path)) return refuse();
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
  return { bind, identity, stop, request, required, confirmUpload };
}

export const browserWorkspace = workspaceBinding(() => window.dispatchEvent(new Event(WORKSPACE_CHANGED)));
export const workspaceFetch = browserWorkspace.request;
export const workspaceFetchRequired = browserWorkspace.required;
