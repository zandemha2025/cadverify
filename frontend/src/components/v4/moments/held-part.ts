"use client";

/**
 * The part someone added on the sign-in screen, picked up after sign-in.
 *
 * It waits in this browser's IndexedDB (lib/pending-part.ts), keyed to the
 * email it was held for, for at most two hours. It is handed only to the
 * signed-in account with that same email, and taken at most once.
 *
 * The phone screen only looks up its name. Opening Check after the gate
 * is the first point at which a file is consumed.
 * Only an account-bound part may start automatically after authentication.
 */
import * as React from "react";
import { useAuth } from "@/components/ui/auth-provider";
import { browserPendingPartStore, peekPendingPartFor, takePendingPart } from "@/lib/pending-part";

/** undefined while reading, null when this account has no file waiting. */
export function useWaitingPartName(): string | null | undefined {
  const { user } = useAuth();
  const email = user?.email;
  const [state, setState] = React.useState<{ email: string; name: string | null } | null>(null);
  React.useEffect(() => {
    if (!email) return;
    let live = true;
    void peekPendingPartFor(browserPendingPartStore(), email).then((part) => {
      if (live) setState({ email, name: part?.name ?? null });
    });
    return () => { live = false; };
  }, [email]);
  return state && state.email === email ? state.name : undefined;
}

export function useHeldPart(enabled: boolean): { file: File | null; ready: boolean } {
  const { user } = useAuth();
  const email = user?.email ?? null;
  const [state, setState] = React.useState<{ email: string; file: File | null } | null>(null);
  // Share the take across repeated effects, never across signed-in accounts.
  const pending = React.useRef<{ email: string; result: Promise<File | null> } | null>(null);
  React.useEffect(() => {
    if (!email) {
      pending.current = null;
      return;
    }
    // Pausing for a permission refresh must not discard a take in progress.
    if (!enabled) return;
    if (pending.current?.email !== email) {
      pending.current = { email, result: takePendingPart(browserPendingPartStore(), email) };
    }
    let live = true;
    void pending.current.result.then((file) => {
      if (!live) return;
      setState({ email, file });
    });
    return () => {
      live = false;
    };
  }, [email, enabled]);
  return enabled && state && state.email === email ? { file: state.file, ready: true } : { file: null, ready: false };
}
