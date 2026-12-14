"use client";

import * as React from "react";
import { bindAccountAnalytics, resetAccountAnalytics } from "@/lib/analytics";
import { accountLogout, type LogoutNotice } from "@/lib/account-logout";
import { clearSignupPhone } from "@/components/v4/moments/signup-phone";

/**
 * Client auth context. The authoritative session is server-side (the (app)
 * layout calls `verifySession()` and passes the resolved user down here); this
 * provider just exposes that identity to client components (account menu) and a
 * `signOut()` that clears the first-party cookie via the logout route. There is
 * NO localStorage/API-key state anymore — the platform is session-gated.
 */
export type SessionUser = {
  id: number;
  email: string;
  role: string;
  auth_provider: string;
};

interface AuthState {
  user: SessionUser | null;
  signOut: () => Promise<void>;
}

const AuthContext = React.createContext<AuthState>({
  user: null,
  signOut: async () => {},
});

export function AuthProvider({
  user,
  children,
}: {
  user: SessionUser | null;
  children: React.ReactNode;
}) {
  const [leaving, setLeaving] = React.useState(false);
  const [notice, setNotice] = React.useState<LogoutNotice | null>(null);
  React.useEffect(() => {
    if (!leaving) return bindAccountAnalytics(user?.id, "app");
  }, [user?.id, leaving]);
  const signOut = React.useCallback(async () => {
    if (leaving) return;
    setLeaving(true);
    clearSignupPhone();
    resetAccountAnalytics();
    const outcome = await accountLogout(user?.id);
    if (outcome) setNotice(outcome);
    else window.location.replace("/login");
  }, [leaving, user?.id]);

  const value = React.useMemo<AuthState>(
    () => ({ user, signOut }),
    [user, signOut]
  );

  // Even if revocation failed, never leave private workspace contents on screen.
  if (leaving) return (
    <main data-private className="ph-no-capture mx-auto max-w-lg px-6 py-16 text-base [overflow-wrap:anywhere]">
      {notice ? <>
        <h1 className="mb-3 text-xl font-semibold">{notice.localOnly ? "Signed out of this browser" : "Sign-out unconfirmed"}</h1>
        <p role={notice.localOnly ? "status" : "alert"}>{notice.message}</p>
        <button type="button" className="mt-5 min-h-11 underline" onClick={() => window.location.replace(notice.localOnly ? "/login" : "/")}>
          {notice.localOnly ? "Go to sign in" : "Check account status"}
        </button>
      </> : <p role="status">Signing out…</p>}
    </main>
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return React.useContext(AuthContext);
}
