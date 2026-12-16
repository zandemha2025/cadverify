"use client";

import { useEffect } from "react";
import type { Usage } from "./domain";

const MAX_VISIBLE_AGE = 60_000;

function nextCheck(rows: Usage[]) {
  const now = Date.now();
  let delay = MAX_VISIBLE_AGE;
  function include(value?: string | null) {
    const time = value ? Date.parse(value) : NaN;
    if (time > now) delay = Math.min(delay, time - now + 100);
  }
  for (const row of rows) {
    include(row.permissions_change_at);
    include(row.decision?.review_change_at);
    include(row.requirements.valid_from);
    include(row.requirements.valid_to);
    include(row.design.valid_from);
    include(row.design.valid_to);
    for (const grant of Object.values(row.review_authority ?? {})) include(grant?.expires_at);
    for (const review of row.decision?.reviews ?? []) include(review.valid_until);
  }
  return delay;
}

/** Recheck a visible decision on return and at the next known change in authority.
 * The server decides what remains visible. Hidden tabs wait until they are shown. */
export function useUsageRefresh(data: Usage | Usage[] | null, refresh: () => void, paused = false) {
  useEffect(() => {
    if (paused) return;
    const check = () => {
      if (document.visibilityState === "visible") refresh();
    };
    const resume = (event: PageTransitionEvent) => {
      if (event.persisted) check();
    };
    // A failed read can retry on reconnect, but must never poll an unavailable record.
    const timer = data && window.setTimeout(check, nextCheck(Array.isArray(data) ? data : [data]));
    window.addEventListener("pageshow", resume);
    window.addEventListener("online", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      if (timer != null) window.clearTimeout(timer);
      window.removeEventListener("pageshow", resume);
      window.removeEventListener("online", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [data, refresh, paused]);
}
