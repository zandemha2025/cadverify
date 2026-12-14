/**
 * Where a signed-in person lands with v4 on (behind UI_V4 only; today's pages
 * keep /verify). Return paths still go through safeLocalPath.
 */
import { R } from "../routes.ts";
import { MOMENT_ROUTES } from "./routes.ts";

/** After sign-in, magic link and invite acceptance. */
export const V4_HOME = R.home;
/** After creating an account: Home, which before any part offers a file upload and Design Studio (N5). */
export const V4_SIGNUP_HOME = R.home;
/** The phone check can resume a part from an existing session. */
export const V4_HELD_PART = MOMENT_ROUTES.phone;

/** Send a new account straight into its workspace unless phone verification started. */
export function afterSignup({ next, phone }: { next: string; phone: "sent" | "failed" | null }): string {
  if (!phone) return next;
  return next && next !== V4_HELD_PART ? `${V4_HELD_PART}?next=${encodeURIComponent(next)}` : V4_HELD_PART;
}

/** Today's post-auth default (/verify) becomes Home; any other server path is kept. */
export function v4Landing(path: string): string {
  return path === "/verify" || path.startsWith("/verify?") || path.startsWith("/verify#") ? V4_HOME : path;
}

export const SUPPORT_MAILTO = "mailto:nazeem@scalecad.ai?subject=ScaleCAD%20sign-in%20help";
