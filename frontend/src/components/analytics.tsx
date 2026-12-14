"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import posthog from "posthog-js";
import { inEnabledDocument, watchDocumentPolicy } from "@/lib/processors";
import { ANALYTICS_PREFERENCES_EVENT, analyticsAllowed, campaignForPage, clearCampaign, matchesAnalyticsAccount, optionalAnalytics, resetAccountAnalytics, signedOutSite, track } from "@/lib/analytics";
import { analyticsSurface, cleanAnalyticsEvent, isolatedMeasurement, publicReplayAllowed, routeLabel } from "@/lib/analytics-privacy";
import {
  CHOICES_EVENT,
  CHOICES_KEY,
  LEGACY_KEY,
  NONE,
  effectiveChoices,
  privacyPause,
  readChoices,
  saveChoices,
  trackingFreePath,
  withdrawn,
  type PrivacyChoices,
} from "@/lib/privacy-choices";
import { startVisitorTool, rb2bAllowed } from "@/lib/rb2b";
import { isAppPath } from "@/lib/app-routes";

const SAVE_WARNINGS = {
  tab: "This tab has paused all optional tools. Your browser couldn’t save this change for other tabs. Try again or clear site data.",
  page: "Your browser blocked this change. Visitor identification may still be running. Clear site data and close this tab, or allow storage and try again.",
  cleared: "Your browser couldn’t save those choices. All optional tools are off. Allow storage and try again.",
};

/**
 * Three separate choices (see lib/privacy-choices): product analytics and
 * session recordings (PostHog), and business visitor identification (RB2B).
 * All off until chosen through Privacy choices in the site footer or account
 * menu. Supplier share pages (/s/...) load none of these tools.
 */
export function Analytics({ token, nonce, blocked = false }: { token: string; nonce?: string; blocked?: boolean }) {
  const path = usePathname();
  const [choices, setChoices] = React.useState<PrivacyChoices | null>(null);
  const [ready, setReady] = React.useState(false);
  const [asked, setAsked] = React.useState(false);
  const [issue, setIssue] = React.useState<keyof typeof SAVE_WARNINGS | null>(null);
  const [showNotice, setShowNotice] = React.useState(false);
  const permitted = React.useSyncExternalStore(watchDocumentPolicy, inEnabledDocument, () => !blocked);
  const free = blocked || !permitted || trackingFreePath(path);
  const on = free ? NONE : effectiveChoices(choices);

  React.useEffect(() => {
    setChoices(readChoices());
    const pause = privacyPause();
    setIssue(pause);
    setShowNotice(pause === "tab");
    setReady(true);
    const reread = () => setChoices(readChoices());
    const fromStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === CHOICES_KEY || e.key === LEGACY_KEY) reread();
    };
    window.addEventListener(CHOICES_EVENT, reread);
    window.addEventListener("storage", fromStorage);
    return () => {
      window.removeEventListener(CHOICES_EVENT, reread);
      window.removeEventListener("storage", fromStorage);
    };
  }, []);

  React.useEffect(() => {
    if (!ready) return;
    if (on.analytics) campaignForPage(location.search);
    else clearCampaign();
  }, [on.analytics, path, ready]);

  React.useEffect(() => {
    if (!ready) return;
    if (!on.analytics) {
      optionalAnalytics(() => { if (posthog.__loaded) posthog.stopSessionRecording(); });
      resetAccountAnalytics();
      optionalAnalytics(() => { if (posthog.__loaded) posthog.opt_out_capturing(); });
      window.dispatchEvent(new Event("scalecad-analytics-ready"));
      return;
    }
    if (!token) return;
    optionalAnalytics(() => {
      if (!posthog.__loaded) posthog.init(token, {
        api_host: "https://us.i.posthog.com", ui_host: "https://us.posthog.com",
        defaults: "2026-05-30", person_profiles: "identified_only",
        opt_out_useragent_filter: isolatedMeasurement(location.hostname, token),
        save_campaign_params: false, save_referrer: false,
        capture_pageview: false, capture_pageleave: true,
        autocapture: { dom_event_allowlist: ["click"], element_allowlist: ["a", "button"] },
        mask_all_text: true, mask_all_element_attributes: true,
        respect_dnt: true, capture_exceptions: true, capture_heatmaps: false,
        capture_performance: { web_vitals: true },
        disable_session_recording: true, enable_recording_console_log: false,
        session_recording: {
          maskAllInputs: true, maskTextSelector: "*", maskAllElementAttributes: true,
          blockSelector: "form,input,textarea,select,canvas,[data-private]",
          captureCanvas: { recordCanvas: false }, recordCrossOriginIframes: false,
          recordHeaders: false, recordBody: false,
          maskCapturedNetworkRequestFn: () => null,
        },
        before_send: event => {
          if (!analyticsAllowed()) return null;
          if (!matchesAnalyticsAccount(event?.properties.distinct_id)) return null;
          if (event?.event === "$snapshot" && (!effectiveChoices().recordings || !publicReplayAllowed(location.pathname, location.search, location.hash))) return null;
          const cleaned = cleanAnalyticsEvent(event, campaignForPage());
          if (cleaned && !publicReplayAllowed(location.pathname, location.search, location.hash)) delete cleaned.properties.$heatmap_data;
          return cleaned;
        },
      });
      posthog.opt_in_capturing({ captureEventName: false });
    });
    window.dispatchEvent(new Event("scalecad-analytics-ready"));
  }, [on.analytics, ready, token]);

  React.useEffect(() => {
    if (!ready || !on.analytics) return;
    const replay = publicReplayAllowed(path, location.search, location.hash);
    optionalAnalytics(() => {
      if (!posthog.__loaded) return;
      if (replay && on.recordings) posthog.startSessionRecording(); else posthog.stopSessionRecording();
      posthog.set_config({ capture_heatmaps: replay && path === "/pilot" });
      posthog.register({ surface: analyticsSurface(path) });
    });
    track("$pageview", {
      $current_url: `${location.origin}${routeLabel(path)}`, $pathname: routeLabel(path), surface: analyticsSurface(path),
      ...(path === "/" && signedOutSite() ? { status: "signed_out" } : {}),
    });
    return () => {
      track("$pageleave", { $current_url: `${location.origin}${routeLabel(path)}`, $pathname: routeLabel(path), surface: analyticsSurface(path) });
      optionalAnalytics(() => { if (posthog.__loaded) posthog.stopSessionRecording(); });
    };
  }, [path, on.analytics, on.recordings, ready]);

  const loadedVisitorTool = React.useRef(false);
  const inApp = isAppPath(path);
  React.useEffect(() => {
    if (!ready || !on.analytics || inApp) return;
    // Count the marked signup link once, before the visitor tool's document
    // handler can stop the click from reaching React. track rechecks consent.
    const signup = (event: MouseEvent) => {
      if (event.button === 0 && event.target instanceof Element && event.target.closest("a[data-site-signup]")) {
        track("site_create_account_clicked");
      }
    };
    window.addEventListener("click", signup, true);
    return () => window.removeEventListener("click", signup, true);
  }, [ready, on.analytics, inApp]);

  const visitorTracking = ready && !free && !inApp && rb2bAllowed(
    typeof location === "undefined" ? "" : location.hostname, path,
    typeof location === "undefined" ? "" : location.search,
    typeof location === "undefined" ? "" : location.hash,
    on.visitors,
  );

  React.useEffect(() => {
    // RB2B has no stop API. Discard the document if another tab withdraws
    // consent or client-side navigation bypasses the link handler below.
    if (visitorTracking) {
      if (!startVisitorTool(nonce)) return;
      loadedVisitorTool.current = true;
    } else {
      if (!loadedVisitorTool.current || !("reb2b" in window)) return;
      if (issue !== "page") {
        location.reload();
        return;
      }
      // A reload would restore old consent. Keep private routes out of this document.
    }
    const navigate = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement) || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      const url = new URL(anchor.href);
      if (url.origin !== location.origin || (url.pathname === location.pathname && url.search === location.search && url.hash)) return;
      event.preventDefault();
      event.stopPropagation();
      location.assign(url.href);
    };
    const reload = () => location.reload();
    document.addEventListener("click", navigate, true);
    window.addEventListener("popstate", reload);
    return () => { document.removeEventListener("click", navigate, true); window.removeEventListener("popstate", reload); };
  }, [visitorTracking, nonce, issue]);

  // "Privacy choices" in the footer or the account menu opens the panel with what is on now.
  React.useEffect(() => {
    const ask = () => { setShowNotice(false); setAsked(true); };
    window.addEventListener(ANALYTICS_PREFERENCES_EVENT, ask);
    return () => window.removeEventListener(ANALYTICS_PREFERENCES_EVENT, ask);
  }, []);

  function choose(next: PrivacyChoices) {
    const before = effectiveChoices(choices);
    const saved = saveChoices(next);
    setChoices(saved ?? NONE);
    setIssue(saved ? null : privacyPause() ?? "cleared");
    setAsked(!saved);
    const stop = withdrawn(before, effectiveChoices(saved));
    if (stop.stopAnalytics) clearCampaign();
    if (stop.stopRecordings) optionalAnalytics(() => { if (posthog.__loaded) posthog.stopSessionRecording(); });
  }

  if (!ready) return null;
  if (free) return asked ? (
    <aside data-private role="status" className="fixed bottom-3 left-3 right-3 sm:right-auto z-50 max-w-md rounded-xl border bg-white p-4 text-sm text-black shadow-lg">
      <p>Analytics, recordings and visitor identification are off here. Saved choices apply only where the workspace allows them.</p>
      <button className="mt-3 rounded border px-3 py-2" type="button" onClick={() => setAsked(false)}>Close</button>
    </aside>
  ) : null;
  return <>
    {showNotice && issue && !asked && (
      <div role="alert" className="fixed inset-x-3 bottom-3 z-50 mx-auto max-w-md rounded-xl border bg-white p-4 text-sm text-black shadow-lg">
        {SAVE_WARNINGS[issue]}
        <button type="button" className="block min-h-11 underline" onClick={() => setShowNotice(false)}>Dismiss</button>
      </div>
    )}
    {asked && <ChoicesPanel current={choices} warning={issue && SAVE_WARNINGS[issue]} onSave={choose} onClose={() => setAsked(false)} />}
  </>;
}

const ROWS: { key: keyof PrivacyChoices; title: string; what: string }[] = [
  { key: "analytics", title: "Product analytics (PostHog)", what: "Counts page views, clicks, signups and saved results you open. Excludes your files, file names and passwords." },
  { key: "recordings", title: "Session recordings (PostHog)", what: "Records public website pages with all text and form fields masked. Never inside the app." },
  { key: "visitors", title: "Business visitor identification (RB2B)", what: "May match a public website visit to a company and business contact for sales follow-up. Never runs in the app." },
];

function ChoicesPanel({ current, warning, onSave, onClose }: {
  current: PrivacyChoices | null;
  warning: string | null;
  onSave: (choices: PrivacyChoices) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = React.useState<PrivacyChoices>(current ?? NONE);
  const dialog = React.useRef<HTMLDialogElement>(null);
  const id = React.useId();

  function submit(choices: PrivacyChoices) {
    setDraft(NONE);
    onSave(choices);
  }

  React.useLayoutEffect(() => {
    const panel = dialog.current;
    panel?.showModal();
    return () => panel?.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      onCancel={onClose}
      aria-labelledby={id}
      aria-describedby={`${id}-summary`}
      data-private
      className="ph-no-capture m-auto w-[calc(100%-24px)] max-w-md max-h-[calc(100dvh-24px)] overflow-auto rounded-xl border border-black/15 bg-white p-5 text-sm leading-snug text-black shadow-lg backdrop:bg-black/35"
    >
      <h2 id={id} className="text-lg font-semibold">Privacy choices</h2>
      <p id={`${id}-summary`} className="mt-1 text-black/70">
        {current ? "Change your choices for this browser." : "Each setting stays off until you turn it on."} If your browser sends Do Not Track, all three stay off.
      </p>
      <div className="my-4 flex flex-col gap-4">
        {ROWS.map((row) => {
          const needs = row.key === "recordings" && !draft.analytics;
          return (
            <label key={row.key} className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                className="mt-0.5 size-4 shrink-0"
                aria-labelledby={`${id}-${row.key}`}
                aria-describedby={`${id}-${row.key}-note`}
                checked={draft[row.key] && !needs}
                disabled={needs}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setDraft((previous) => ({ ...previous, [row.key]: checked }));
                }}
              />
              <span>
                <b id={`${id}-${row.key}`} className="font-medium">{row.title}</b>
                <span id={`${id}-${row.key}-note`} className="block text-black/70">
                  {row.what}{needs && " Turn on product analytics to allow recordings."}
                </span>
              </span>
            </label>
          );
        })}
      </div>
      {warning && <p role="alert" className="mb-3">{warning}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => submit(draft)} className="min-h-11 rounded bg-black px-3 text-white">Save choices</button>
        <button type="button" onClick={() => submit(NONE)} className="min-h-11 rounded border px-3">Decline all</button>
        <button type="button" onClick={onClose} className="min-h-11 px-2">Cancel</button>
        <a href="/privacy#analytics" className="inline-flex min-h-11 items-center px-2 underline">Details</a>
      </div>
    </dialog>
  );
}
