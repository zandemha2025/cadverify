import { accountHeaders } from "./workspace-binding.ts";

export type LogoutNotice = { localOnly: boolean; message: string };

const unconfirmed = {
  localOnly: false,
  message: "We couldn’t confirm sign-out. Check your connection and sign in again to end any remaining sessions.",
};

/** A missing, partial or failed response cannot confirm sign-out on other devices. */
export async function accountLogout(userId: number | undefined): Promise<LogoutNotice | null> {
  if (userId === undefined) return unconfirmed;
  try {
    const response = await fetch("/api/auth/logout", {
      method: "POST", headers: accountHeaders(userId), redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    const body = await response.json();
    if (response.status === 200 && body?.ok === true && body.sessionsRevoked === true && !body.alreadySignedOut) return null;
    const detail = body?.detail;
    if (typeof detail?.message !== "string" || !detail.message.trim()) return unconfirmed;
    if (response.status === 200 && body.ok === true && body.alreadySignedOut === true &&
        body.sessionsRevoked === false && detail.code === "already_signed_out") {
      return { localOnly: true, message: detail.message };
    }
    if ((response.status === 409 || response.status === 503) &&
        ["session_conflict", "workspace_changed", "logout_unconfirmed"].includes(detail.code)) {
      return { localOnly: false, message: detail.message };
    }
  } catch { /* The browser may have changed sessions while the request was in flight. */ }
  return unconfirmed;
}
