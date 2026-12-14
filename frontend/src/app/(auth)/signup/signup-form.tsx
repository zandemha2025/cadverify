"use client";

import { useAuthSubmission } from "@/components/auth/use-auth-submission";
import * as React from "react";
import { useSearchParams } from "next/navigation";
import { authLanding } from "@/lib/auth-landing";
import { AuthField, AuthFrame, AuthSubmit, AuthTextLink } from "@/components/auth/auth-frame";
import { SignupDataNote } from "@/components/site/signup-data-note";
import { freeCheckLimits } from "@/components/v4/moments/email-tier";
import type { SignupLimits } from "@/lib/plans";
import { authErrorMessage } from "@/lib/api-recovery";
import { identifyAccount, signupMetadata, track } from "@/lib/analytics";

export function SignupForm({ freeChecks }: { freeChecks: SignupLimits }) {
  const next = authLanding(useSearchParams().get("next"));
  const [hydrated, setHydrated] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const submission = useAuthSubmission();

  React.useEffect(() => {
    setHydrated(true);
  }, []);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // The browser may have filled these fields before React started.
    const fields = new FormData(e.currentTarget);
    const email = fields.get("email");
    const password = fields.get("password");
    setError(null);
    try {
      const res = await submission.post("password", () => fetch("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password, ...signupMetadata() }),
      }));
      if (!res) return;
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(authErrorMessage(res.status, data, "Could not create your account."));
        return;
      }
      try {
        if (data?.user?.id) identifyAccount(data.user.id);
        track("signup_completed", { auth_provider: "password" });
      } catch { /* Analytics must never interrupt a completed signup. */ }
      window.location.href = next;
    } catch {
      setError("Could not connect. Please try again in a moment.");
    }
  }

  return (
    <AuthFrame
      eyebrow="Sign up"
      title="Create your account"
      body={`${freeCheckLimits(freeChecks)} No credit card.`}
      footer={<>Already have an account? <AuthTextLink href={`/login?next=${encodeURIComponent(next)}`}>Log in</AuthTextLink></>}
    >
      <p style={{ margin: "0 0 12px", fontSize: 14 }}><AuthTextLink href="/privacy#collect">Account privacy</AuthTextLink></p>
      <form method="post" onSubmit={onSubmit} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <AuthField id="email" name="email" label="Email" type="email" autoComplete="email" required placeholder="you@company.com" />
        {/* HTML counts UTF-16 units; allow two per server-validated code point. */}
        <AuthField id="password" name="password" label="Password" type="password" autoComplete="new-password" required maxLength={256} placeholder="Create a password" error={error} hint="8–128 characters, with a letter and a digit." />
        <SignupDataNote />
        <AuthSubmit loading={submission.busy} disabled={!hydrated}>Create account</AuthSubmit>
      </form>
    </AuthFrame>
  );
}
