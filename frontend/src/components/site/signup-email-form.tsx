"use client";

import { useId, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowRight, Check, Mail } from "lucide-react";
import { TurnstileWidget } from "@/components/auth/turnstile-widget";
import { authErrorMessage } from "@/lib/api-recovery";
import { emailTier, freeCheckLimits, offersFreeChecks, tierHint } from "@/components/v4/moments/email-tier";
import { useAuthSubmission } from "@/components/auth/use-auth-submission";
import { siteSignupMethod } from "@/lib/public-signup";
import { loginHrefForReturnPath, safeLocalPath } from "@/lib/safe-return-path";
import { signupHref } from "@/lib/site/navigation";
import { SignupDataNote } from "./signup-data-note";
import { SiteCta, useSiteSession } from "./site-shell";

export function SignupEmailForm() {
  const { user, siteKey, passwordSignup, nonce, ssoLoginPath, freeChecks } = useSiteSession();
  const next = safeLocalPath(useSearchParams().get("next"), "");
  const login = loginHrefForReturnPath(next);
  const id = useId();
  const emailField = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ recipient: string | null } | null>(null);
  const submission = useAuthSubmission();
  const busy = submission.busy && !sent;
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [reset, setReset] = useState(0);
  const tier = emailTier(email);
  const hint = tierHint(email, freeChecks);
  const hasFreeChecks = offersFreeChecks(freeChecks, tier);

  function showEmailError() {
    setError(null);
    setEmailError(emailField.current?.value.trim() ? "Enter a complete email address, like you@example.com." : "Enter your email address.");
    emailField.current?.focus();
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    const address = emailField.current?.value.trim() ?? "";
    setEmail(address);
    if (!emailTier(address)) return showEmailError();
    setEmailError(null);
    if (!token) { setError("Complete the security check first."); return; }
    setError(null);
    try {
      const res = await submission.post("link", () => fetch("/api/auth/magic/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: address, turnstileToken: token, ...(next ? { next } : {}) }),
      }));
      if (!res) return;
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(authErrorMessage(res.status, data, "Could not send a sign-in link."));
      const recipient = typeof data?.sent_to === "string" ? data.sent_to.trim() : "";
      setSent({ recipient: emailTier(recipient) ? recipient : null });
    } catch (err) { setError(err instanceof Error ? err.message : "Could not send a sign-in link. Please try again."); setToken(null); setReset(value => value + 1); }
  }

  function changeEmail() {
    submission.reset();
    setSent(null);
    setEmail("");
    setToken(null);
  }
  if (user) return <div className="cv-signup-card"><SiteCta /><Link href="/history">View your saved checks</Link></div>;
  const privacy = <Link href="/privacy#collect">Account privacy</Link>;
  const links = (
    <div className="cv-signup-links" inert={busy}>
      <span>Have an account? <Link href={login}>Sign in</Link></span>
      {ssoLoginPath && (
        <span>
          <a href={ssoLoginPath}>Sign in with your company account</a>
        </span>
      )}
    </div>
  );
  if (siteSignupMethod(siteKey, passwordSignup) !== "magic") return <div className="cv-signup-card">
    {passwordSignup ? <>
      <p>Create your account with an email and password. {freeCheckLimits(freeChecks)}</p>
      <p className="cv-signup-terms">No credit card. {privacy}</p>
      <SignupDataNote />
      <Link className="cv-button" href={signupHref(next)}>{hasFreeChecks ? "Try ScaleCAD free" : "Create account"}<ArrowRight size={16} aria-hidden="true" /></Link>
    </> : <p>Contact your organization administrator to create an account.</p>}
    {links}
  </div>;
  return <div className="cv-signup-card">
    {sent ? (
      <div role="status" className="cv-signup-sent">
        <Mail size={44} aria-hidden="true" />
        <h2>Check your inbox.</h2>
        <p>We sent a sign-in link{sent.recipient && <> to <strong className="ph-no-capture" data-private dir="ltr" style={{ overflowWrap: "anywhere" }}>{sent.recipient}</strong></>}. If you don’t see it, check your spam folder or try another address.</p>
        <button className="cv-button cv-button-secondary" type="button" onClick={changeEmail}>Use a different email</button>
      </div>
    ) : <>
      <p className="cv-signup-terms">No password. No credit card. {privacy}</p>
      <form method="post" onSubmit={submit}>
        <label htmlFor={id}>Email</label>
        <input
          ref={emailField} id={id} name="email" type="email" autoComplete="email" required readOnly={busy}
          maxLength={320} placeholder="you@company.com"
          onBlur={event => setEmail(event.target.value)}
          onChange={event => { setEmail(event.target.value); setEmailError(null); }}
          onInvalid={event => { event.preventDefault(); showEmailError(); }}
          aria-invalid={emailError ? true : undefined}
          aria-describedby={emailError ? `${id}-error` : `${id}-tier`}
        />
        {emailError && <p role="alert" id={`${id}-error`}>{emailError}</p>}
        <p id={`${id}-tier`} className="cv-email-tier" data-tier={hasFreeChecks && tier || "empty"} aria-live="polite">
          {hint.tone === "ok" && <Check size={16} aria-hidden="true" />}
          <span><strong>{hint.chip}.</strong> {hint.text}</span>
        </p>
        {siteKey ? <TurnstileWidget siteKey={siteKey} nonce={nonce} resetSignal={reset} onToken={setToken} /> : <p>Email sign-up is unavailable in this environment. <Link href={login}>Log in</Link> or <Link href="/contact">contact us</Link>.</p>}
        {error && <p role="alert">{error}</p>}
        <SignupDataNote />
        <button className="cv-button" type="submit" disabled={!siteKey || !token || busy}>{busy ? "Sending…" : hasFreeChecks ? "Try ScaleCAD free" : "Send sign-in link"}<ArrowRight size={16} aria-hidden="true" /></button>
      </form>
      {links}
    </>}
  </div>;
}
