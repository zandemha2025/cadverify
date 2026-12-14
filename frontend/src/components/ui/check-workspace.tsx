import type { ReactNode } from "react";
import { getSessionOrganizationAccess, verifySession } from "@/lib/dal";
import { CheckAccess, CheckBoundary } from "@/components/ui/check-boundary";

export async function CheckScope({ children }: { children: ReactNode }) {
  const [user, access] = await Promise.all([verifySession(), getSessionOrganizationAccess()]);
  return (
    <CheckAccess userId={user.id} orgId={access?.activeOrgId}>
      {children}
    </CheckAccess>
  );
}

export function CheckWorkspace({ children }: { children: ReactNode }) {
  return <CheckScope><CheckBoundary>{children}</CheckBoundary></CheckScope>;
}
