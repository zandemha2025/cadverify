"use client";

import * as React from "react";
import { useAuth } from "@/components/ui/auth-provider";
import { browserPendingPartStore, peekPendingPartFor, takePendingPart, type PendingPartOwner } from "@/lib/pending-part";
import { browserWorkspace } from "@/lib/workspace-binding";

export function useHeldOwner(): PendingPartOwner | null {
  const userId = useAuth().user?.id;
  const identity = browserWorkspace.identity();
  const orgId = identity && identity.userId === userId ? identity.orgId : null;
  return React.useMemo(() => userId && orgId ? { userId, orgId } : null, [userId, orgId]);
}

/** undefined while reading, null when no file is waiting for this workspace. */
export function useWaitingPartName(): string | null | undefined {
  const owner = useHeldOwner();
  const [state, setState] = React.useState<{ owner: PendingPartOwner; name: string | null } | null>(null);
  React.useEffect(() => {
    if (!owner) return;
    let live = true;
    void peekPendingPartFor(browserPendingPartStore(), owner).then((part) => {
      if (live) setState({ owner, name: part?.name ?? null });
    });
    return () => { live = false; };
  }, [owner]);
  if (!owner) return null;
  return state?.owner === owner ? state.name : undefined;
}

export function useHeldPart(enabled: boolean): { file: File | null; ready: boolean } {
  const owner = useHeldOwner();
  const [state, setState] = React.useState<{ owner: PendingPartOwner; file: File | null } | null>(null);
  const pending = React.useRef<{ owner: PendingPartOwner; result: Promise<File | null> } | null>(null);
  React.useEffect(() => {
    if (!owner) {
      pending.current = null;
      return;
    }
    // A permission refresh or a repeated effect may interrupt the same take.
    if (!enabled) return;
    if (pending.current?.owner !== owner) {
      pending.current = { owner, result: takePendingPart(browserPendingPartStore(), owner) };
    }
    let live = true;
    void pending.current.result.then((file) => {
      if (live) setState({ owner, file });
    });
    return () => { live = false; };
  }, [owner, enabled]);
  return enabled && owner && state?.owner === owner ? { file: state.file, ready: true } : { file: null, ready: false };
}
