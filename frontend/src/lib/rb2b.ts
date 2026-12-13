import { publicReplayAllowed } from "./analytics-privacy.ts";

// Next can defer the inline loader until after a navigation.
export const RB2B_SCRIPT = `!function(key) {if (window.location.pathname === "/" || window.reb2b) return;window.reb2b = {loaded: true};var s = document.createElement("script");s.async = true;s.src = "https://ddwl4m2hdecbv.cloudfront.net/b/" + key + "/" + key + ".js.gz";document.getElementsByTagName("script")[0].parentNode.insertBefore(s, document.getElementsByTagName("script")[0]);}("E63P0HY01JOW");`;

export function rb2bAllowed(hostname: string, path: string, search: string, hash: string, consent: boolean): boolean {
  // The homepage holds files before a client-side transition to sign-up.
  // The visitor script has no stop API, so it must never start there.
  return consent && hostname === "scalecad.ai" && path !== "/" && publicReplayAllowed(path, search, hash);
}
