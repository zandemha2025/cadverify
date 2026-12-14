import { campaignLabels } from "./campaign-attribution.ts";

const PUBLIC_PAGES = new Set(["/", "/pilot", "/contact", "/company", "/about", "/method", "/platform", "/security", "/privacy", "/terms", "/teams", "/for-in-house-manufacturing", "/for-shop-owners", "/for-sourcing", "/for-design-engineering", "/for-cost-engineering"]);
const SITE = new Set([
  ...PUBLIC_PAGES, "/dpa", "/pilot-report", "/status", "/teams/cost-engineering", "/teams/design-engineering",
  "/teams/in-house-manufacturing", "/teams/shop-owners", "/teams/sourcing",
]);

export function analyticsSurface(path: string) {
  return SITE.has(path) ? "site" : "app";
}

const ROUTES = new Set([...SITE].flatMap(p => p.split("/")) .concat(["api", "proxy", "auth", "login", "signup", "forgot-password", "reset-password", "verify", "analyze", "analyses", "cost", "cost-decisions", "catalog", "capability-investment", "batch", "history", "onboarding", "settings", "integrations", "notifications", "rfq-packages", "designs", "keys", "reconstruct", "s", "processes", "materials", "machines", "shops", "validate", "validate-quick", "me", "usage", "logout", "pilot-request"]));

export function routeLabel(path: string): string {
  return path.split("?")[0].split("#")[0].split("/").map(p => ROUTES.has(p) ? p : ":id").join("/");
}

/** Only the disposable loopback browser can send automated events to the test collector. */
export function isolatedMeasurement(host: string, project: string) {
  return host === "127.0.0.1" && /^phc_CIOnly[a-f0-9]{36}$/.test(project);
}

export function publicReplayAllowed(path: string, search: string, hash: string): boolean {
  // Exclude the account-entry page even when public replay is enabled.
  return path !== "/" && PUBLIC_PAGES.has(path) && !search && !hash;
}

function cleanUrl(value: unknown, referrer = false): string {
  try {
    const url = new URL(String(value));
    return `${url.origin}${referrer ? "/" : routeLabel(url.pathname)}`;
  } catch { return ""; }
}

// Unknown properties are discarded, including DOM text, identifiers and request bodies.
const SAFE = new Set(["distinct_id", "$anon_distinct_id", "$device_id", "$session_id", "$window_id", "$insert_id", "$lib", "$lib_version", "$browser", "$browser_version", "$os", "$os_version", "$device_type", "$screen_height", "$screen_width", "$viewport_height", "$viewport_width", "$referring_domain", "$is_identified", "$process_person_profile", "$pageview_id", "$prev_pageview_id", "$event_type", "$time", "$web_vitals_LCP_value", "$web_vitals_INP_value", "$web_vitals_CLS_value", "$web_vitals_FCP_value", "surface", "tool", "method", "status", "duration_ms", "error_code", "plan", "auth_provider", "timezone", "$feature_flag", "$feature_flag_response"]);

export function cleanAnalyticsEvent<T extends { event: string; properties: Record<string, unknown>; $set?: unknown; $set_once?: unknown }>(event: T | null, campaign?: unknown): T | null {
  if (!event) return null;
  // The app identifies by account ID only. SDK person properties can retain an earlier visit's URL and campaign.
  const clean = { ...event };
  delete clean.$set;
  delete clean.$set_once;
  if (event.event === "$snapshot") {
    clean.properties = Object.fromEntries(Object.entries(event.properties).filter(([key]) => !/^(?:\$initial_)?utm_/.test(key)));
    return clean;
  }
  const properties: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(event.properties)) {
    if (key === "token" && typeof value === "string" && /^phc_[A-Za-z0-9]+$/.test(value)) properties[key] = value;
    else if (SAFE.has(key) && (typeof value === "string" || typeof value === "number" || typeof value === "boolean")) properties[key] = value;
    else if (["$current_url", "$initial_current_url"].includes(key)) properties[key] = cleanUrl(value);
    else if (["$referrer", "$initial_referrer"].includes(key)) properties[key] = cleanUrl(value, true);
    else if (["$pathname", "$prev_pageview_pathname"].includes(key)) properties[key] = routeLabel(String(value));
    else if (key.startsWith("$prev_pageview_") && typeof value === "number" && Number.isFinite(value)) properties[key] = value;
  }
  // The SDK can batch points from different pages. Only keep this public
  // document's points. Check the original URL before removing its query.
  const heatmap = event.properties.$heatmap_data;
  const current = event.properties.$current_url;
  if (heatmap && typeof heatmap === "object" && typeof current === "string") {
    try {
      const url = new URL(current);
      const points = (heatmap as Record<string, unknown>)[current];
      if (publicReplayAllowed(url.pathname, url.search, url.hash) && Array.isArray(points)) {
        properties.$heatmap_data = { [current]: points };
      }
    } catch { /* Ignore invalid URLs. */ }
  }
  if (event.event === "$exception") {
    // Stack locations still group errors; free-text messages can contain customer CAD data.
    const errors = event.properties.$exception_list;
    if (Array.isArray(errors)) properties.$exception_list = errors.slice(0, 5).map(error => ({
      type: /^[A-Za-z]+Error$/.test(error?.type) ? error.type : "Error",
      value: "Application error (message redacted)",
      stacktrace: { frames: (Array.isArray(error?.stacktrace?.frames) ? error.stacktrace.frames : []).slice(0, 40).map((frame: { filename?: string; lineno?: number; colno?: number }) => ({
        filename: cleanUrl(frame.filename), lineno: frame.lineno, colno: frame.colno,
      })) },
    }));
  }
  return { ...clean, properties: { ...properties, ...campaignLabels(campaign) } };
}
