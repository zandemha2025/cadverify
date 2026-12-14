import { twoStepHref } from "../components/two-step/href.ts";
import { safeLocalPath } from "./safe-return-path.ts";
import { UI_V4 } from "./ui-v4-flag.ts";
import { VERIFY_UI } from "./verify-flag.ts";

export const AUTH_HOME = UI_V4 ? "/app" : VERIFY_UI ? "/verify" : "/history";

/** Older sign-in links can carry /verify even when that workspace is off. */
export function authLanding(next: unknown = null, needsCode = false): string {
  const path = safeLocalPath(next, AUTH_HOME);
  const destination = AUTH_HOME !== "/verify" && /^\/verify\/?(?:[?#]|$)/.test(path) ? AUTH_HOME : path;
  return needsCode ? twoStepHref(destination) : destination;
}
