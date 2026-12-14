/**
 * Where a signed-in person lands with v4 on (behind UI_V4 only; today's pages
 * keep /verify). Return paths still go through safeLocalPath.
 */
import { R } from "../routes.ts";

/** After sign-up, sign-in, magic link and invite acceptance. */
export const V4_HOME = R.home;

/** Today's post-auth default (/verify) becomes Home; any other server path is kept. */
export function v4Landing(path: string): string {
  return path === "/verify" || path.startsWith("/verify?") || path.startsWith("/verify#") ? V4_HOME : path;
}

export const SUPPORT_MAILTO = "mailto:nazeem@scalecad.ai?subject=ScaleCAD%20sign-in%20help";
