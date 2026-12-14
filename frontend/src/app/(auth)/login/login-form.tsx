"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AuthField, AuthFrame, AuthSubmit, AuthTextLink } from "@/components/auth/auth-frame";
import { TurnstileWidget } from "@/components/auth/turnstile-widget";
import { safeLocalPath } from "@/lib/safe-return-path";
import { authErrorMessage } from "@/lib/api-recovery";
import { twoStepHref } from "@/components/two-step/href";
import { useAuthSubmission } from "@/components/auth/use-auth-submission";

const POST_LOGIN_HOME = "/verify";

export function LoginForm({
  turnstileSiteKey,
  nonce,
  passwordEnabled,
  ssoLoginPath,
  canRegister,
  freeChecks,
}: {
  turnstileSiteKey?: string;
  nonce?: string;
  passwordEnabled: boolean;
  ssoLoginPath?: string;
  canRegister: boolean;
  freeChecks?: { work: number; personal: number };
}) {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeLocalPath(params.get("next"), POST_LOGIN_HOME);
  const [hydrated, setHydrated] = React.useState(false);
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const submission = useAuthSubmission();
  const [magicEmail, setMagicEmail] = React.useState("");
  const [magicError, setMagicError] = React.useState<string | null>(null);
  const [turnstileToken, setTurnstileToken] = React.useState<string | null>(null);
  const [turnstileReset, setTurnstileReset] = React.useState(0);

  React.useEffect(() => {
    setHydrated(true);
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const res = await submission.post("password", () => fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      }));
      if (!res) return;
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(authErrorMessage(res.status, data, "Invalid email or password."));
        return;
      }
      // Two-step sign-in: the password was right; the code comes next.
      window.location.href = data?.two_step ? twoStepHref(next) : next;
    } catch {
      setError("Could not reach the server. Please try again.");
    }
  }

  async function onMagicSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!turnstileToken) {
      setMagicError("Complete the security check first.");
      return;
    }
    setMagicError(null);
    try {
      const res = await submission.post("link", () => fetch("/api/auth/magic/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: magicEmail, turnstileToken, ...(next !== POST_LOGIN_HOME ? { next } : {}) }),
      }));
      if (!res) return;
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMagicError(authErrorMessage(res.status, data, "Could not send a sign-in link."));
        setTurnstileReset((value) => value + 1);
        return;
      }
      router.push("/magic/sent");
    } catch {
      setMagicError("Could not send a sign-in link. Please try again.");
      setTurnstileReset((value) => value + 1);
    }
  }

  return (
    <AuthFrame
      eyebrow="Secure workspace"
      title="Log in to ScaleCAD"
      body={
        passwordEnabled
          ? "Welcome back. Enter your email and password."
          : turnstileSiteKey
            ? "New or returning, enter your email. We'll send a one-time sign-in link."
            : ssoLoginPath
              ? "Continue through your organization's approved identity provider."
              : "Sign-in is unavailable here."
      }
      footer={
        canRegister ? (
          <>New here? <AuthTextLink href={`/signup?next=${encodeURIComponent(next)}`}>Create an account</AuthTextLink></>
        ) : (
          <span className="st-mono" style={{ fontSize: 11, color: "#53635a" }}>
            Access is managed by your organization administrator.
          </span>
        )
      }
    >
      {ssoLoginPath && (
        <>
          <a
            href={ssoLoginPath}
            style={{ display: "block", width: "100%", borderRadius: 999, background: "#f5f5f7", color: "#050506", padding: "13px 18px", textAlign: "center", textDecoration: "none", fontSize: 14, fontWeight: 500 }}
          >
            Continue with enterprise SSO
          </a>
        </>
      )}

      {ssoLoginPath && passwordEnabled && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, margin: "24px 0", color: "#53635a", fontSize: 11 }}>
          <span style={{ height: 1, flex: 1, background: "#dbe1da" }} />
          OR USE PASSWORD
          <span style={{ height: 1, flex: 1, background: "#dbe1da" }} />
        </div>
      )}

      {passwordEnabled && <form onSubmit={onSubmit} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <AuthField
          id="email"
          name="email"
          label="Email"
          type="email"
          autoComplete="email"
          required
          placeholder="you@company.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <AuthField
          id="password"
          name="password"
          label="Password"
          type="password"
          autoComplete="current-password"
          required
          placeholder="Your password"
          value={password}
          error={error}
          onChange={(e) => setPassword(e.target.value)}
        />
        <AuthSubmit loading={submission.method === "password"} disabled={!hydrated || submission.busy}>Log in</AuthSubmit>
        <div style={{ textAlign: "center", fontSize: 13 }}>
          <AuthTextLink href="/forgot-password">Forgot your password?</AuthTextLink>
        </div>
      </form>}

      {turnstileSiteKey && (
        <>
          <div id="magic-link" style={{ display: "flex", alignItems: "center", gap: 12, margin: passwordEnabled || ssoLoginPath ? "24px 0" : "0 0 24px", color: "#53635a", fontSize: 11 }}>
            <span style={{ height: 1, flex: 1, background: "#dbe1da" }} />
            {passwordEnabled || ssoLoginPath ? "OR USE A ONE-TIME LINK" : "USE A ONE-TIME LINK"}
            <span style={{ height: 1, flex: 1, background: "#dbe1da" }} />
          </div>
          <form onSubmit={onMagicSubmit} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <AuthField
              id="magic-email"
              name="magic-email"
              label="Email for sign-in link"
              type="email"
              autoComplete="email"
              required
              placeholder="you@company.com"
              value={magicEmail}
              error={magicError}
              onChange={(e) => setMagicEmail(e.target.value)}
              hint={freeChecks && !magicError ? `New here? A work email gets ${freeChecks.work} free checks, a personal one ${freeChecks.personal}. No credit card.` : undefined}
            />
            <TurnstileWidget
              siteKey={turnstileSiteKey}
              nonce={nonce}
              resetSignal={turnstileReset}
              onToken={setTurnstileToken}
            />
            <AuthSubmit loading={submission.method === "link"} disabled={!hydrated || !turnstileToken || submission.busy}>
              Email me a sign-in link
            </AuthSubmit>
          </form>
        </>
      )}
    </AuthFrame>
  );
}
