"use client";

/**
 * The part someone added on the sign-in screen, picked up after sign-in.
 *
 * It waits in this browser's IndexedDB (lib/pending-part.ts), keyed to the
 * email it was held for, for at most two hours. It is handed only to the
 * signed-in account with that same email, and taken at most once.
 *
 * `useHeldPart()` → `{ file, ready }`: call it on a signed-in v4 page; `ready`
 * turns true once the store has been read (`file` is null when nothing waits).
 * Only an account-bound part may start automatically after authentication.
 */
import * as React from "react";
import { useAuth } from "@/components/ui/auth-provider";
import { browserPendingPartStore, takePendingPart } from "@/lib/pending-part";
import { markHeld } from "../onboard/state";

export function useHeldPart(): { file: File | null; ready: boolean } {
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
    if (pending.current?.email !== email) {
      pending.current = { email, result: takePendingPart(browserPendingPartStore(), email) };
    }
    let live = true;
    void pending.current.result.then((file) => {
      if (!live) return;
      if (file) markHeld(file);
      setState({ email, file });
    });
    return () => {
      live = false;
    };
  }, [email]);
  return state && state.email === email ? { file: state.file, ready: true } : { file: null, ready: false };
}
