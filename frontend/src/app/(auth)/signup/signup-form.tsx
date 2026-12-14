"use client";

import { useAuthSubmission } from "@/components/auth/use-auth-submission";
import * as React from "react";
import { useSearchParams } from "next/navigation";
import { safeLocalPath } from "@/lib/safe-return-path";
import { AuthField, AuthFrame, AuthSubmit, AuthTextLink } from "@/components/auth/auth-frame";
import { SignupDataNote } from "@/components/site/signup-data-note";
import { authErrorMessage } from "@/lib/api-recovery";
import { identifyAccount, signupMetadata, track } from "@/lib/analytics";

export function SignupForm({ freeChecks }: { freeChecks?: { work: number; personal: number } }) {
  const next = safeLocalPath(useSearchParams().get("next"), "/verify");
  const [hydrated, setHydrated] = React.useState(false);
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const submission = useAuthSubmission();

  React.useEffect(() => {
    setHydrated(true);
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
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
      eyebrow="Free account"
      title="Create your account"
      body={`Start with ${freeChecks?.work ?? 15} checks with a work email, ${freeChecks?.personal ?? 3} with a personal one. No credit card.`}
      footer={<>Already have an account? <AuthTextLink href={`/login?next=${encodeURIComponent(next)}`}>Log in</AuthTextLink><span style={{ display: "block", marginTop: 10, fontSize: 12, lineHeight: 1.5 }}><SignupDataNote /></span></>}
    >
      <form onSubmit={onSubmit} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <AuthField id="email" name="email" label="Email" type="email" autoComplete="email" required placeholder="you@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />
        {/* HTML counts UTF-16 units; allow two per server-validated code point. */}
        <AuthField id="password" name="password" label="Password" type="password" autoComplete="new-password" required maxLength={256} placeholder="Create a password" value={password} error={error} hint="8–128 characters, with a letter and a digit." onChange={(e) => setPassword(e.target.value)} />
        <AuthSubmit loading={submission.busy} disabled={!hydrated}>Create account</AuthSubmit>
      </form>
    </AuthFrame>
  );
}
