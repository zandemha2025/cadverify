/**
 * The signed-in account supplies its own number through GET /account/phone.
 * Only the result of sending a code crosses the sign-up redirect in this tab.
 *
 * When free checks need a verified phone, creating the account sends the code
 * to the number typed there at once, and the phone check opens on "Enter code"
 * instead of asking for the number again. Another account in the same tab
 * must never inherit this step or the previous account's error.
 *
 * Why a code didn't go is shown only on the way from sign-up to the phone
 * check (ERROR_FRESH_MS): a refusal such as "Try again in 9 minutes" is true
 * when it's said, not on a visit an hour later. After that, Send code asks the
 * server again and shows its current answer.
 */

export type SignupPhone = {
  /** When the code was sent (ms), or null when it wasn't. */
  sentAt: number | null;
  /** Why the code wasn't sent, in the server's words. */
  error: string | null;
};

export type GateStart = { step: "phone" | "code"; phone: string; error: string | null; resendIn: number };

type KV = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const KEY = "scalecad.signup-phone";
/** A code from sign-up is still worth typing for this long (Twilio Verify codes last 10 minutes). */
export const CODE_FRESH_MS = 10 * 60 * 1000;
export const RESEND_S = 30;
/** A sign-up's reason for not sending is shown on the phone check only this soon after. */
export const ERROR_FRESH_MS = 60 * 1000;

export function rememberSignupPhone(store: KV | null, userId: number, value: SignupPhone, now = Date.now()): void {
  if (!Number.isSafeInteger(userId) || userId <= 0) return clearSignupPhone(store);
  try {
    store?.setItem(KEY, JSON.stringify({ userId, sentAt: value.sentAt, error: value.error, at: now }));
  } catch {
    clearSignupPhone(store);
  }
}

export function readSignupPhone(store: KV | null, userId: number, now = Date.now()): SignupPhone | null {
  try {
    const raw = store?.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<SignupPhone & { userId: number; at: number }> | null;
    if (!Number.isSafeInteger(userId) || userId <= 0 || v?.userId !== userId || "phone" in v ||
        typeof v.at !== "number" || !Number.isSafeInteger(v.at) || v.at > now || now - v.at >= CODE_FRESH_MS) {
      clearSignupPhone(store);
      return null;
    }
    const sentAt = typeof v.sentAt === "number" && Number.isSafeInteger(v.sentAt) &&
      v.sentAt <= v.at && now - v.sentAt < CODE_FRESH_MS ? v.sentAt : null;
    const error = now - v.at < ERROR_FRESH_MS && typeof v.error === "string" ? v.error : null;
    return { sentAt, error };
  } catch {
    clearSignupPhone(store);
    return null;
  }
}

export function clearSignupPhone(store: KV | null = sessionStore()): void {
  try {
    store?.removeItem(KEY);
  } catch { /* Some stores allow replacing an entry but refuse removal. */ }
  try {
    if (store?.getItem(KEY)) store.setItem(KEY, "");
  } catch { /* Every read still checks the account and expiry. */ }
}

/** Where the phone check opens: on the code when sign-up sent one, else on the number (filled in when known). */
export function gateStart(fromSignup: SignupPhone | null, onFile: string | null, now = Date.now()): GateStart {
  if (onFile && fromSignup?.sentAt != null) {
    const waited = Math.floor((now - fromSignup.sentAt) / 1000);
    return { step: "code", phone: onFile, error: null, resendIn: Math.max(0, RESEND_S - waited) };
  }
  return { step: "phone", phone: onFile ?? "", error: fromSignup?.error ?? null, resendIn: 0 };
}

export function sessionStore(): KV | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}
