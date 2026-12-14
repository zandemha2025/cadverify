"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useAuth } from "@/components/ui/auth-provider";
import { browserWorkspace, WORKSPACE_CHANGED } from "@/lib/workspace-binding";

type Access = { userId: number; orgId: string | null | undefined };
const AccessContext = createContext<Access | null>(null);

export function CheckAccess({ children, ...access }: Access & { children: ReactNode }) {
  return <AccessContext.Provider value={access}>{children}</AccessContext.Provider>;
}

export function CheckBoundary({ children, inline = false }: { children: ReactNode; inline?: boolean }) {
  const access = useContext(AccessContext);
  const account = useAuth().user?.id;
  const userId = access?.userId;
  const orgId = access?.orgId;
  const [bound, setBound] = useState<Access | "changed" | null>(null);

  useEffect(() => {
    if (!account || account !== userId) {
      browserWorkspace.stop();
      setBound("changed");
      return;
    }
    if (!orgId) return;
    const changed = () => setBound("changed");
    window.addEventListener(WORKSPACE_CHANGED, changed);
    if (browserWorkspace.bind(account, orgId)) setBound({ userId: account, orgId });
    else changed();
    return () => window.removeEventListener(WORKSPACE_CHANGED, changed);
  }, [account, userId, orgId]);

  const changed = bound === "changed" || !account || account !== userId;
  if (changed || !orgId) {
    return (
      <div role="alert" className={inline ? "text-sm" : "mx-auto max-w-lg px-6 py-16"}>
        <p>{changed ? "Your workspace changed." : orgId === null
          ? "Choose an active organization before checking a file."
          : "We couldn’t confirm your workspace."}</p>
        <button type="button" className="mr-4 min-h-11 underline" onClick={() => window.location.reload()}>
          Reload workspace
        </button>
        {!changed && orgId === null && (
          <Link href="/settings/organization" className="inline-flex min-h-11 items-center underline">
            Open organization settings
          </Link>
        )}
      </div>
    );
  }
  if (!bound || bound.userId !== account || bound.orgId !== orgId)
    return <span role="status" className="text-sm">Checking workspace…</span>;
  return children;
}
