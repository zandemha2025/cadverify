/**
 * Same-origin logout. The dashboard token is stateless, so deleting only this
 * browser's cookie would leave a copied pre-logout cookie usable until expiry.
 * Revoke the user's current session version server-side before clearing the
 * first-party cookie. This invalidates every outstanding dashboard cookie for
 * the account, which is the safe behavior until sessions have independent IDs.
 */
import { NextResponse } from "next/server";
import { backendUrl } from "@/lib/api-base";
import { clearSession, getSessionToken } from "@/lib/session";
import { conflictingSessions, SESSION_COOKIE } from "@/lib/session-cookie";
import { crossSiteRefusal } from "@/lib/same-origin-request";
import { ACCOUNT_HEADER } from "@/lib/workspace-binding";

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

function conflict(code: "session_conflict" | "workspace_changed", message: string) {
  return NextResponse.json({ detail: { code, message } }, { status: 409, headers: NO_STORE });
}

function alreadySignedOut() {
  return NextResponse.json({
    ok: true,
    alreadySignedOut: true,
    sessionsRevoked: false,
    detail: {
      code: "already_signed_out",
      message: "This browser has no active sign-in. Sign in and sign out again to end sessions on other devices.",
    },
  }, { headers: NO_STORE });
}

export async function POST(req: Request) {
  // Signing out ends every session of the account, so another site can't do it either.
  const crossSite = crossSiteRefusal(req);
  if (crossSite) return crossSite;
  // A host-only deletion could silently expose the other account's shared cookie.
  if (conflictingSessions(req.headers.get("cookie"))) {
    return conflict("session_conflict", "We couldn’t sign you out because this browser sent two different sign-ins. " +
      "Close other ScaleCAD tabs and clear site data for ScaleCAD before signing in again.");
  }
  const token = await getSessionToken();
  if (!token) return alreadySignedOut();
  let revoked = false;
  let inactive = false;
  try {
    const expected = req.headers.get(ACCOUNT_HEADER);
    const headers = new Headers({ cookie: `${SESSION_COOKIE}=${token}` });
    if (expected !== null) headers.set(ACCOUNT_HEADER, expected);
    const response = await fetch(backendUrl("/auth/logout-all"), {
      method: "POST",
      headers,
      cache: "no-store",
      redirect: "error",
    });
    if (response.status === 409) {
      return conflict("workspace_changed", "The signed-in account changed. We didn’t sign anyone out. Reload and check which account is open.");
    }
    const data = await response.json();
    const code = data?.detail?.code ?? data?.code;
    // The API returns a null version if no account row was updated.
    revoked = response.status === 200 && data?.ok === true &&
      Number.isSafeInteger(data.session_version) && data.session_version > 0;
    inactive = (response.status === 401 && (code === "dashboard_auth_required" || code === "session_revoked")) ||
      (response.status === 403 && code === "account_deactivated");
  } catch { /* Still clear the local cookie without claiming server-side revocation. */ }
  await clearSession();
  if (revoked) return NextResponse.json({ ok: true, sessionsRevoked: true }, { headers: NO_STORE });
  if (inactive) return alreadySignedOut();
  return NextResponse.json({
    detail: {
      code: "logout_unconfirmed",
      message: "We asked this browser to clear its local sign-in, but a session may still be active. " +
        "Clear site data for ScaleCAD and try again when the service is available.",
    },
  }, { status: 503, headers: NO_STORE });
}
