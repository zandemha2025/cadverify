import posthog from "posthog-js";
import { CHOICES_EVENT, CHOICES_KEY, LEGACY_KEY, effectiveChoices, trackingFreePath } from "./privacy-choices.ts";
import { inEnabledDocument } from "./processors.ts";
import { firstCampaign } from "./campaign-attribution.ts";
import { accountHeaders } from "./workspace-binding.ts";

/** The bundled v2 key; the three separate choices live in ./privacy-choices. */
export const ANALYTICS_CONSENT = LEGACY_KEY;
/** Dispatch on window to open the privacy choices (the footer's "Privacy choices", the account menu). */
export const ANALYTICS_PREFERENCES_EVENT = "scalecad:analytics-preferences";
function pageAllowsAnalytics(): boolean {
  return inEnabledDocument() && !trackingFreePath(location.pathname);
}

/** Product analytics (PostHog) is allowed: chosen, and no Do Not Track. */
export function analyticsAllowed(): boolean {
  return pageAllowsAnalytics() && effectiveChoices().analytics;
}

export function optionalAnalytics<T>(action: () => T): T | undefined {
  try { return action(); } catch { return undefined; }
}

type AnalyticsBinding = { id: number | undefined; surface: "app" | "site" };
let binding: AnalyticsBinding | undefined;
const ACCOUNT_PREFIX = "scalecad-user-";

export function signedOutSite() {
  return binding?.surface === "site" && binding.id === undefined;
}

// The SDK can restore a different account even in a fresh tab with no campaign.
export function matchesAnalyticsAccount(value: unknown) {
  return typeof value !== "string" || !value.startsWith(ACCOUNT_PREFIX) ||
    (binding?.id !== undefined && value === ACCOUNT_PREFIX + binding.id);
}

function prepareIdentity() {
  if (!analyticsAllowed() || !posthog.__loaded) return false;
  if (matchesAnalyticsAccount(posthog.get_distinct_id())) return true;
  posthog.reset(true);
  if (!analyticsAllowed() || !matchesAnalyticsAccount(posthog.get_distinct_id())) return false;
  // reset clears the SDK's opt-in as well as the old account.
  posthog.opt_in_capturing({ captureEventName: false });
  return true;
}

export function track(event: string, properties: Record<string, string | number | boolean> = {}) {
  optionalAnalytics(() => {
    if (!analyticsAllowed() || !posthog.__loaded || !matchesAnalyticsAccount(posthog.get_distinct_id())) return;
    // A fast signup can replace this document before the next batch goes out.
    if (event === "site_create_account_clicked" || event === "signup_completed") {
      posthog.capture(event, properties, { send_instantly: true });
    } else {
      posthog.capture(event, properties);
    }
  });
}

export function identifyAccount(id: number) {
  if (!Number.isSafeInteger(id) || id < 1) return;
  if (binding?.id !== id) binding = { id, surface: "app" };
  scopeCampaign(id);
  optionalAnalytics(() => {
    if (prepareIdentity()) posthog.identify(ACCOUNT_PREFIX + id);
  });
}

const CAMPAIGN = "scalecad_attribution";
const ACCOUNT = "scalecad_attribution_account";
const writtenHere = new WeakMap<Storage, string>();

export function clearCampaign() {
  optionalAnalytics(() => {
    const tab = sessionStorage;
    writtenHere.delete(tab);
    optionalAnalytics(() => tab.removeItem(CAMPAIGN));
    optionalAnalytics(() => tab.removeItem(ACCOUNT));
    if (tab.getItem(CAMPAIGN) !== null) tab.setItem(CAMPAIGN, "{}");
    if (tab.getItem(ACCOUNT) !== null) tab.setItem(ACCOUNT, "");
  });
}

export function resetAccountAnalytics() {
  clearCampaign();
  optionalAnalytics(() => {
    if (posthog.__loaded) posthog.reset(true);
  });
}

function visitCampaign(search: string, allowed: boolean) {
  if (!allowed) {
    clearCampaign();
    return {};
  }
  const raw = optionalAnalytics(() => {
    const tab = sessionStorage;
    const saved = tab.getItem(CAMPAIGN);
    if (saved !== null && !tab.getItem(ACCOUNT)) {
      clearCampaign();
      return null;
    }
    if (saved === null || writtenHere.get(tab) === saved) return saved;
    // A previous page may have failed to clear a read-only store. Verify removal before reuse.
    writtenHere.delete(tab);
    tab.removeItem(CAMPAIGN);
    return tab.getItem(CAMPAIGN) === null ? saved : null;
  }) ?? null;
  const campaign = firstCampaign(raw, search);
  if (Object.keys(campaign).length) {
    const clean = JSON.stringify(campaign);
    optionalAnalytics(() => {
      const tab = sessionStorage;
      if (raw === clean && writtenHere.get(tab) === clean) return;
      if (!tab.getItem(ACCOUNT)) tab.setItem(ACCOUNT, "public");
      tab.setItem(CAMPAIGN, clean);
      if (tab.getItem(CAMPAIGN) === clean) writtenHere.set(tab, clean);
    });
  }
  return campaign;
}

export function campaignForPage(search = "") {
  return visitCampaign(search, analyticsAllowed());
}

// An account switch in another tab changes the cookie, but leaves this tab's storage intact.
function scopeCampaign(id?: number) {
  const owner = optionalAnalytics(() => sessionStorage.getItem(ACCOUNT));
  if (owner && owner !== "public" && (!id || owner !== String(id))) clearCampaign();
  // Legacy entries carry no account or anonymous-visit provenance.
  if (!owner && optionalAnalytics(() => sessionStorage.getItem(CAMPAIGN))) clearCampaign();
  if (!analyticsAllowed()) clearCampaign();
  else if (id && !optionalAnalytics(() => {
    sessionStorage.setItem(ACCOUNT, String(id));
    return sessionStorage.getItem(ACCOUNT) === String(id);
  })) clearCampaign();
}

export function signupMetadata(id?: number) {
  scopeCampaign(id);
  const allowed = analyticsAllowed();
  return {
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    analytics_consent: allowed,
    utm_source: "",
    utm_medium: "",
    utm_campaign: "",
    ...visitCampaign(window.location.search, allowed),
  };
}

/** A privacy choice applies even when the SDK is disabled or fails to load. */
export function bindAccountAnalytics(id: number | undefined, surface: "app" | "site") {
  if (id !== undefined && (!Number.isSafeInteger(id) || id < 1)) {
    binding = undefined;
    scopeCampaign();
    return;
  }
  const current = { id, surface };
  binding = current;
  // A page can prohibit measurement without a change to the person's preference.
  let optedIn = effectiveChoices().analytics;
  let verified = false;
  let pending: Promise<void> | undefined;
  const ready = () => {
    if (binding !== current) return;
    if (verified && surface === "app" && id) identifyAccount(id);
    else optionalAnalytics(prepareIdentity);
  };
  window.addEventListener("scalecad-analytics-ready", ready);
  const release = () => {
    if (binding === current) binding = undefined;
    window.removeEventListener("scalecad-analytics-ready", ready);
  };
  ready();
  if (id === undefined) {
    scopeCampaign();
    return release;
  }
  const userId = id;
  async function send(body: { analytics_consent: boolean }) {
    try {
      const response = await fetch("/api/auth/profile", {
        method: "POST", keepalive: true,
        headers: { "content-type": "application/json", ...accountHeaders(userId) },
        body: JSON.stringify(body),
      });
      await response.arrayBuffer();
      if (binding !== current) return;
      if (response.status === 409 || response.status === 401) {
        release();
        resetAccountAnalytics();
      } else if (response.ok && body.analytics_consent === optedIn) {
        verified = true;
        ready();
        if (surface === "app") track("account_context_synced");
      }
    } catch { /* An optional profile write must not interrupt account access. */ }
  }
  // Preserve withdrawal order even if the first request is still in flight.
  function sync(body: { analytics_consent: boolean }) {
    const next = pending ? pending.then(() => send(body)) : send(body);
    pending = next;
    void next.then(() => { if (pending === next) pending = undefined; });
  }
  const changed = () => {
    const next = effectiveChoices().analytics;
    if (binding !== current || next === optedIn) return;
    optedIn = next;
    verified = false;
    scopeCampaign(userId);
    if (!optedIn || pageAllowsAnalytics()) sync({ analytics_consent: optedIn });
  };
  const storage = (e: StorageEvent) => {
    if (e.key === null || e.key === CHOICES_KEY || e.key === LEGACY_KEY) changed();
  };
  if (surface === "app" && pageAllowsAnalytics()) sync(signupMetadata(userId));
  else scopeCampaign(userId);
  window.addEventListener(CHOICES_EVENT, changed);
  window.addEventListener("storage", storage);
  return () => {
    release();
    window.removeEventListener(CHOICES_EVENT, changed);
    window.removeEventListener("storage", storage);
  };
}
