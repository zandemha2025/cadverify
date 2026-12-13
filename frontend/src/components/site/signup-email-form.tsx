"use client";

import { useEffect, useId, useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, Mail } from "lucide-react";
import { TurnstileWidget } from "@/components/auth/turnstile-widget";
import { authErrorMessage } from "@/lib/api-recovery";
import { emailTier } from "@/components/v4/moments/email-tier";
import { usePartSubmission } from "@/components/auth/use-part-submission";
import { siteSignupMethod } from "@/lib/public-signup";
import { setPendingFile, takePendingFile } from "@/components/v4/pending-file";
import { fileIssue } from "@/lib/site/file-start";
import { safeLocalPath } from "@/lib/safe-return-path";
import { SignupDataNote } from "./signup-data-note";
import { SiteCta, useSiteSession } from "./site-shell";

export function SignupEmailForm({ part: picked, onRemove }: { part?: File; onRemove?: () => void }) {
  const { user, siteKey, passwordSignup, nonce, ssoLoginPath, freeChecks } = useSiteSession();
  const id = useId();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState<{ recipient: string | null } | null>(null);
  const [carried, setCarried] = useState<File | null>(null);
  const part = picked ?? carried;
  const submission = usePartSubmission();
  const busy = submission.busy && !sent;
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [reset, setReset] = useState(0);
  const tier = emailTier(email);

  useEffect(() => {
    // The homepage owns its picker. Only /signup receives a file from /login.
    if (picked || user || !siteKey) return;
    const file = takePendingFile();
    if (!file) return;
    const issue = fileIssue([file]);
    if (issue) setError(issue);
    else setCarried(file);
  }, [picked, user, siteKey]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!tier || busy) return;
    if (!token) { setError("Complete the security check first."); return; }
    setError(null);
    try {
      const next = part ? null : new URLSearchParams(window.location.search).get("next");
      const res = await submission.post("link", part, email, () => fetch("/api/auth/magic/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: email.trim(), turnstileToken: token, ...(next ? { next: safeLocalPath(next) } : {}) }),
      }));
      if (!res) return;
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(authErrorMessage(res.status, data, "Could not send a sign-in link."));
      const recipient = typeof data?.sent_to === "string" ? data.sent_to.trim() : "";
      setSent({ recipient: emailTier(recipient) ? recipient : null });
    } catch (err) { setError(err instanceof Error ? err.message : "Could not send a sign-in link. Please try again."); setToken(null); setReset(value => value + 1); }
  }

  async function changeEmail() {
    if (!await submission.reset()) return;
    setSent(null);
    setEmail("");
    setToken(null);
  }
  if (user) return <div className="cv-signup-card"><SiteCta /><Link href="/history">View your saved checks</Link></div>;
  const links = (
    <div className="cv-signup-links" inert={busy}>
      <span>Have an account? <Link href="/login" onNavigate={() => { if (part) setPendingFile(part); }}>Sign in</Link></span>
      {ssoLoginPath && (
        <span>
          {part && <span id={`${id}-company`}>With company sign-in, you’ll need to choose your file again.</span>}{" "}
          <a href={ssoLoginPath} aria-describedby={part ? `${id}-company` : undefined}>Sign in with your company account</a>
        </span>
      )}
    </div>
  );
  if (siteSignupMethod(siteKey, passwordSignup) !== "magic") return <div className="cv-signup-card">
    {passwordSignup ? <>
      <p>Create your account with an email and password. New accounts start with {freeChecks.work} free checks for work email or {freeChecks.personal} for personal email.</p>
      <Link className="cv-button" href="/signup" onNavigate={() => { if (part) setPendingFile(part); }}>Try ScaleCAD free<ArrowRight size={16} aria-hidden="true" /></Link>
      <p className="cv-signup-terms">No credit card. <SignupDataNote /></p>
    </> : <p>Contact your organization administrator to create an account.</p>}
    {links}
  </div>;
  return <div className="cv-signup-card">
    {carried && (
      <div className="ph-no-capture" data-private aria-live="polite" style={{ overflowWrap: "anywhere" }}>
        <bdi>{carried.name}</bdi>
        <p>Open the sign-in link in this browser to check your part.</p>
        <button className="cv-text-link" type="button" disabled={busy} onClick={async () => {
          if (await submission.reset()) setCarried(null);
        }}>Remove file</button>
      </div>
    )}
    {sent ? (
      <div role="status" className="cv-signup-sent">
        <Mail size={44} aria-hidden="true" />
        <h2>Check your inbox.</h2>
        <p>We sent a sign-in link{sent.recipient && <> to <strong className="ph-no-capture" data-private dir="ltr" style={{ overflowWrap: "anywhere" }}>{sent.recipient}</strong></>}. If you don’t see it, check your spam folder or try another address.</p>
        <button className="cv-button cv-button-secondary" type="button" onClick={changeEmail}>Use a different email</button>
      </div>
    ) : <>
      <form onSubmit={submit}>
        <label htmlFor={id}>Work email</label>
        <input id={id} name="email" type="email" autoComplete="email" required readOnly={busy} maxLength={320} placeholder="you@company.com" value={email} onChange={event => setEmail(event.target.value)} aria-describedby={`${id}-tier`} />
        <p id={`${id}-tier`} className="cv-email-tier" data-tier={tier || "empty"} aria-live="polite">
          {tier === "personal" ? <><strong>New personal accounts start with {freeChecks.personal} free checks.</strong> Use your work email to start with {freeChecks.work}.</>
            : tier === "work" ? <><Check size={16} aria-hidden="true" /><strong>New work accounts start with {freeChecks.work} free checks.</strong></>
              : `New accounts start with ${freeChecks.work} free checks for work email or ${freeChecks.personal} for personal email.`}
        </p>
        {siteKey ? <TurnstileWidget siteKey={siteKey} nonce={nonce} resetSignal={reset} onToken={setToken} /> : <p>Email sign-up is unavailable in this environment. <Link href="/login">Log in</Link> or <Link href="/contact">contact us</Link>.</p>}
        {error && <p role="alert">{error}</p>}
        <button className="cv-button" type="submit" disabled={!siteKey || !token || busy}>{busy ? "Sending…" : "Try ScaleCAD free"}<ArrowRight size={16} aria-hidden="true" /></button>
        <p className="cv-signup-terms">No password. No credit card. <SignupDataNote /></p>
      </form>
      {links}
    </>}
    {submission.problem && <p role="alert">{submission.problem}</p>}
    {part && onRemove && (
      <button className="cv-text-link" type="button" disabled={busy} onClick={async () => {
        if (await submission.reset()) onRemove();
      }}>Use a different file</button>
    )}
  </div>;
}
