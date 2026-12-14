import { publicReplayAllowed } from "./analytics-privacy.ts";
import { effectiveChoices } from "./privacy-choices.ts";

export function rb2bAllowed(hostname: string, path: string, search: string, hash: string, consent: boolean): boolean {
  return consent && hostname === "scalecad.ai" && publicReplayAllowed(path, search, hash);
}

/** Route and consent may have changed since the component last rendered.
 * Recheck both synchronously when inserting the external script. */
export function startVisitorTool(nonce?: string): boolean {
  const browser = window as Window & { reb2b?: { loaded: boolean } };
  const { hostname, pathname, search, hash } = browser.location;
  if (!rb2bAllowed(hostname, pathname, search, hash, effectiveChoices().visitors)) return false;
  if (browser.reb2b) return true;
  const script = document.createElement("script");
  if (nonce) script.nonce = nonce;
  script.async = true;
  script.src = "https://ddwl4m2hdecbv.cloudfront.net/b/E63P0HY01JOW/E63P0HY01JOW.js.gz";
  browser.reb2b = { loaded: true };
  document.head.appendChild(script);
  return true;
}
