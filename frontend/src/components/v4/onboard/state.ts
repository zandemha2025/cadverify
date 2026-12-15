"use client";

/** The shop dialog is local to this tab. Tips are remembered per person. */
import * as React from "react";
import { parseTips, tipsKey, type TipsState } from "./first-run";

const listeners = new Set<() => void>();
let shopOpenFor: string | null = null;

function emit() {
  for (const l of listeners) l();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** "Make it about your shop" opened over a part (from the shop card, Home or a link). */
export function openShopSheet(key: string): void {
  shopOpenFor = key;
  emit();
}

export function closeShopSheet(): void {
  shopOpenFor = null;
  emit();
}

export function useShopSheet(key: string | null): boolean {
  return React.useSyncExternalStore(subscribe, () => !!key && shopOpenFor === key, () => false);
}

/* ── tips, remembered per person ───────────────────────────────────────── */

export function readTips(userId: number | string | null | undefined): TipsState | null {
  if (userId == null) return null;
  try {
    return parseTips(window.localStorage.getItem(tipsKey(userId)));
  } catch {
    return parseTips(null);
  }
}

export function writeTips(userId: number | string | null | undefined, s: TipsState): void {
  if (userId == null) return;
  try {
    window.localStorage.setItem(tipsKey(userId), JSON.stringify(s));
  } catch {
    /* storage off: the tips still close for this visit */
  }
}

/* ── Home's first-run sheet, dismissed per person ──────────────────────── */

export function setupDismissKey(userId: number | string): string {
  return `scalecad_firstrun_home_v1:${userId}`;
}

export function readSetupDismissed(userId: number | string | null | undefined): boolean {
  if (userId == null) return false;
  try {
    return window.localStorage.getItem(setupDismissKey(userId)) === "1";
  } catch {
    return false;
  }
}

export function writeSetupDismissed(userId: number | string, v: boolean): void {
  try {
    if (v) window.localStorage.setItem(setupDismissKey(userId), "1");
    else window.localStorage.removeItem(setupDismissKey(userId));
  } catch {
    /* storage off: Home goes back to the usual view for this visit */
  }
}
