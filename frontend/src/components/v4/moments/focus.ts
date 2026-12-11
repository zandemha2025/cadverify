"use client";

/**
 * Dialog focus handling for the moments: focus moves into the dialog on open,
 * Tab and Shift+Tab stay inside, Esc calls `onEscape`, and focus returns to
 * whatever had it when the dialog closes.
 */
import * as React from "react";

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export function trapFocus(e: React.KeyboardEvent, root: HTMLElement | null, onEscape: () => void) {
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    onEscape();
    return;
  }
  if (e.key !== "Tab" || !root) return;
  const active = root.ownerDocument.activeElement;
  const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null || el === active);
  if (!items.length) {
    e.preventDefault();
    root.focus();
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const outsideSequence = !items.includes(active as HTMLElement);
  if (e.shiftKey && (active === first || outsideSequence)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (active === last || outsideSequence)) {
    e.preventDefault();
    first.focus();
  }
}

export function useFocusTrap(ref: React.RefObject<HTMLElement | null>, onEscape: () => void, open = true) {
  React.useEffect(() => {
    if (!open) return;
    const back = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>("[data-autofocus]") ?? ref.current;
    first?.focus();
    return () => {
      if (back && document.contains(back)) back.focus();
    };
  }, [ref, open]);
  return React.useCallback(
    (e: React.KeyboardEvent) => trapFocus(e, ref.current, onEscape),
    [ref, onEscape],
  );
}
