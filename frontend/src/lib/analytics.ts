import posthog from "posthog-js";
import { firstCampaign } from "./campaign-attribution.ts";
import { CHOICES_EVENT, CHOICES_KEY, LEGACY_KEY, effectiveChoices } from "./privacy-choices.ts";
import { accountHeaders } from "./workspace-binding.ts";

/** The bundled v2 key; the three separate choices live in ./privacy-choices. */
export const ANALYTICS_CONSENT = LEGACY_KEY;
/** Dispatch on window to open the privacy choices (the footer's "Privacy choices", the account menu). */
export const ANALYTICS_PREFERENCES_EVENT = "scalecad:analytics-preferences";
/** Product analytics (PostHog) is allowed: chosen, and no Do Not Track. */
export function analyticsAllowed(): boolean {
  return effectiveChoices().analytics;
}

export function optionalAnalytics<T>(action: () => T): T | undefined {
  try { return action(); } catch { return undefined; }
}

export function track(event: string, properties: Record<string, string | number | boolean> = {}) {
  optionalAnalytics(() => {
    if (analyticsAllowed() && posthog.__loaded) posthog.capture(event, properties);
  });
}

export function identifyAccount(id: number) {
  if (!Number.isSafeInteger(id) || id < 1) return;
  scopeCampaign(id);
  optionalAnalytics(() => {
    if (analyticsAllowed() && posthog.__loaded) posthog.identify(`scalecad-user-${id}`);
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
  if (owner && owner !== "public" && (!id || owner !== String(id))) resetAccountAnalytics();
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
  if (!id || !Number.isSafeInteger(id) || id < 1) {
    scopeCampaign();
    return;
  }
  const userId = id;
  let allowed = analyticsAllowed();
  let active = true;
  let verified = false;
  let pending: Promise<void> | undefined;
  const identify = () => {
    if (active && verified && surface === "app") identifyAccount(userId);
  };
  async function send(body: { analytics_consent: boolean }) {
    try {
      const response = await fetch("/api/auth/profile", {
        method: "POST", keepalive: true,
        headers: { "content-type": "application/json", ...accountHeaders(userId) },
        body: JSON.stringify(body),
      });
      await response.arrayBuffer();
      if (!active) return;
      if (response.status === 409 || response.status === 401) {
        active = false;
        resetAccountAnalytics();
      } else if (response.ok && body.analytics_consent === allowed) {
        verified = true;
        identify();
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
    const next = analyticsAllowed();
    if (!active || next === allowed) return;
    allowed = next;
    verified = false;
    scopeCampaign(userId);
    sync({ analytics_consent: allowed });
  };
  const storage = (e: StorageEvent) => {
    if (e.key === null || e.key === CHOICES_KEY || e.key === LEGACY_KEY) changed();
  };
  if (surface === "app") sync(signupMetadata(userId));
  else scopeCampaign(userId);
  window.addEventListener(CHOICES_EVENT, changed);
  window.addEventListener("storage", storage);
  window.addEventListener("scalecad-analytics-ready", identify);
  return () => {
    active = false;
    window.removeEventListener(CHOICES_EVENT, changed);
    window.removeEventListener("storage", storage);
    window.removeEventListener("scalecad-analytics-ready", identify);
  };
}
