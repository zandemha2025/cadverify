"use client";

/**
 * Sign in (board X1), behind UI_V4. Same calls and rules as today's login form:
 * POST /api/auth/login (password, when AUTH_MODE allows it), POST
 * /api/auth/magic/start (email link, only with a Turnstile site key and a
 * passed security check), the SSO path when one is configured, safe `next`
 * return paths, and any previously selected part (IndexedDB, keyed to the
 * email, picked up once after sign-in).
 */
import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { authErrorMessage } from "@/lib/api-recovery";
import { isSupportedCad } from "@/lib/cad-file";
import { PENDING_PART_MAX_BYTES } from "@/lib/pending-part";
import { usePartSubmission } from "@/components/auth/use-part-submission";
import { safeLocalPath } from "@/lib/safe-return-path";
import { FORM_MAX_MB } from "@/lib/upload-limit";
import { setPendingFile, takePendingFile } from "../pending-file";
import { Chip } from "../ui";
import { adoptTyped } from "./early-typing";
import { tierHint } from "./email-tier";
import { V4_HELD_PART, V4_HOME, v4Landing } from "./landing";
import { twoStepHref } from "@/components/two-step/href";
import { SecurityCheck } from "./turnstile";
import "./moments.css";

type Step = "link" | "password" | "sent";

const MAIL = (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <rect x="3.5" y="5.5" width="17" height="13" rx="2.5" stroke="currentColor" strokeWidth="1.7" />
    <path d="m4.5 7 7.5 6 7.5-6" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
  </svg>
);

function partProblem(file: File): string | null {
  if (!isSupportedCad(file.name)) return "Use a STEP, STL or IGES file.";
  if (!file.size) return "That file is empty.";
  if (file.size > PENDING_PART_MAX_BYTES) return `Parts up to ${FORM_MAX_MB} MB can wait here. Add it after you sign in.`;
  return null;
}

export function V4SignIn({
  turnstileSiteKey,
  nonce,
  passwordEnabled,
  ssoLoginPath,
  freeChecks,
}: {
  turnstileSiteKey?: string;
  nonce?: string;
  passwordEnabled: boolean;
  ssoLoginPath?: string;
  freeChecks: { work: number; personal: number };
  /** Sign-up's own page says whether it takes a password or starts from an email link. */
  passwordSignup?: boolean;
}) {
  const params = useSearchParams();
  const asked = params.get("next");
  const next = v4Landing(safeLocalPath(asked, V4_HOME));
  const explicitNext = asked && next !== V4_HOME ? next : null;
  const linkOn = Boolean(turnstileSiteKey);
  const canSignIn = linkOn || passwordEnabled;

  const [hydrated, setHydrated] = React.useState(false);
  const [step, setStep] = React.useState<Step>(linkOn ? "link" : "password");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const submission = usePartSubmission();
  const busy = submission.busy;
  const [token, setToken] = React.useState<string | null>(null);
  const [resetSignal, setResetSignal] = React.useState(0);
  const [part, setPart] = React.useState<File | null>(null);
  const [heldSent, setHeldSent] = React.useState(false);
  // The address the API mailed the link to (lowercased, "+tag" dropped), never the typed one.
  const [sentTo, setSentTo] = React.useState<string | null>(null);
  const handed = React.useRef(false);
  const emailRef = React.useRef<HTMLInputElement>(null);
  const passwordRef = React.useRef<HTMLInputElement>(null);
  const formRef = React.useRef<HTMLFormElement>(null);

  React.useEffect(() => {
    // Anything typed while the page was still loading stays.
    adoptTyped(formRef.current, { email: setEmail, password: setPassword });
    setHydrated(true);
    if (handed.current) return;
    handed.current = true;
    const file = takePendingFile();
    if (file && !partProblem(file)) setPart(file);
  }, []);

  const hint = tierHint(email, freeChecks);
  const tierShort = hint.tone === "warn" ? `${freeChecks.personal}, personal email` : hint.tone === "ok" ? `${freeChecks.work}, work email` : null;

  async function signInWithPassword() {
    try {
      const res = await submission.post("password", part, email, () => fetch("/api/auth/login", {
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
      // A previously selected part checks first, for this account only.
      const landing = part ? V4_HELD_PART : next;
      // Two-step sign-in: the password was right; the code comes next.
      window.location.href = data?.two_step ? twoStepHref(landing) : landing;
    } catch {
      setError("Could not reach the server. Please try again.");
    }
  }

  async function sendLink() {
    if (!token) {
      setError("Complete the security check first.");
      return;
    }
    try {
      const res = await submission.post("link", part, email, () => fetch("/api/auth/magic/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, turnstileToken: token, ...(explicitNext ? { next: explicitNext } : {}) }),
      }));
      if (!res) return;
      const data = await res.json().catch(() => ({}));
      setResetSignal((n) => n + 1);
      if (!res.ok) {
        setError(authErrorMessage(res.status, data, "Could not send a sign-in link."));
        return;
      }
      setHeldSent(!!part);
      setSentTo(typeof data?.sent_to === "string" && data.sent_to ? data.sent_to : null);
      setStep("sent");
    } catch {
      setError("Could not send a sign-in link. Please try again.");
      setResetSignal((n) => n + 1);
    }
  }

  async function returnToEmail(resend: boolean) {
    if (!await submission.reset()) return;
    setStep("link");
    setToken(null);
    setError(null);
    setNotice(resend ? "Complete the security check, then send the link again." : null);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setNotice(null);
    if (!/^[^@\s]+@[^@\s]+$/.test(email.trim())) {
      setError("Enter your email address.");
      emailRef.current?.focus();
      return;
    }
    if (step === "password" && !password) {
      setError("Enter your password.");
      passwordRef.current?.focus();
      return;
    }
    if (step === "password") void signInWithPassword();
    else void sendLink();
  }

  const signupHref = `/signup${explicitNext ? `?next=${encodeURIComponent(explicitNext)}` : ""}`;
  const meta =
    !canSignIn
      ? ["Through your organization’s identity provider"]
      : step === "password" && !linkOn
        ? ["Email and password"]
        : ["A new email creates an account", "No credit card"];

  return (
    <main id="main" className="world mo-x1" aria-label="Sign in">
      <aside className="sheet" aria-label="Sign in">
        {step !== "sent" ? (
          <div className="swap" style={{ display: "flex", flexDirection: "column" }}>
            <div className="top">
              <h1 className="ptitle">Sign in</h1>
              <p className="pmeta" style={{ marginTop: 6 }}>
                {meta.map((m) => (
                  <span key={m}>{m}</span>
                ))}
              </p>
            </div>
            <form ref={formRef} className="form" onSubmit={submit} noValidate>
              {ssoLoginPath ? (
                <>
                  <a className="btn big" href={ssoLoginPath}>
                    Sign in with SSO
                  </a>
                  {canSignIn ? <div className="or">or</div> : null}
                </>
              ) : null}
              {canSignIn ? (
                <>
                  <label className="field">
                    Email
                    <input
                      ref={emailRef}
                      id="email"
                      name="email"
                      type="email"
                      autoComplete="email"
                      required
                      maxLength={320}
                      placeholder="you@company.com"
                      value={email}
                      aria-invalid={error === "Enter your email address." ? true : undefined}
                      aria-describedby={error === "Enter your email address." ? "signin-error" : undefined}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        if (error) setError(null);
                      }}
                    />
                  </label>
                  <p className="tier" aria-live="polite">
                    <Chip tone={hint.tone}>{hint.chip}</Chip>
                    <span>{hint.text}</span>
                  </p>
                  {step === "password" ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <label className="field">
                        Password
                        <input
                          id="password"
                          ref={passwordRef}
                          name="password"
                          type="password"
                          autoComplete="current-password"
                          required
                          value={password}
                          aria-invalid={error === "Enter your password." ? true : undefined}
                          aria-describedby={error === "Enter your password." ? "signin-error" : undefined}
                          onChange={(e) => {
                            setPassword(e.target.value);
                            if (error) setError(null);
                          }}
                        />
                      </label>
                      <Link href="/forgot-password" style={{ fontSize: 13, alignSelf: "flex-start" }}>
                        Reset password
                      </Link>
                    </div>
                  ) : (
                    <>
                      <SecurityCheck
                        siteKey={turnstileSiteKey ?? ""}
                        nonce={nonce}
                        resetSignal={resetSignal}
                        verified={Boolean(token)}
                        onToken={(t) => {
                          setToken(t);
                          if (t && error === "Complete the security check first.") setError(null);
                        }}
                      />
                    </>
                  )}
                  {part ? (
                    <div className="heldrow ph-no-capture" data-private>
                      <span><b dir="auto">{part.name}</b> · checks after sign-in</span>
                      <button className="btn ghost sm" type="button" disabled={busy} onClick={async () => { if (await submission.reset()) setPart(null); }}>Remove</button>
                    </div>
                  ) : null}
                  {submission.problem || error ? (
                    <p id="signin-error" className="err" role="alert">
                      {submission.problem ?? error}
                    </p>
                  ) : notice ? (
                    <p className="smeta" role="status" style={{ margin: 0 }}>
                      {notice}
                    </p>
                  ) : null}
                  <button className="btn ink big" type="submit" disabled={!hydrated || busy} aria-busy={busy}>
                    {busy ? (step === "password" ? "Signing in…" : "Sending…") : step === "password" ? "Sign in" : "Send link"}
                  </button>
                  {linkOn && passwordEnabled ? (
                    <>
                      <div className="or">or</div>
                      <button
                        className="btn big"
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setStep(step === "password" ? "link" : "password");
                          setError(null);
                        }}
                      >
                        {step === "password" ? "Use email link" : "Use password"}
                      </button>
                    </>
                  ) : null}
                  <span className="links">
                    {/* A previously selected part comes along to sign-up. */}
                    <Link href={signupHref} onNavigate={() => { if (!busy && part) setPendingFile(part); }}>
                      New here? Create an account
                    </Link>
                  </span>
                </>
              ) : (
                <p className="smeta" style={{ margin: 0 }}>
                  Access is managed by your organization administrator.
                </p>
              )}
            </form>
            <p className="fine">
              Work email: {freeChecks.work} free checks. Personal: {freeChecks.personal}. Parts are visible to your team only. <Link href="/terms">Terms</Link> · <Link href="/privacy">Privacy</Link>
            </p>
          </div>
        ) : (
          <div className="swap" style={{ display: "flex", flexDirection: "column" }} role="status">
            <div className="top">
              <span className="mail">{MAIL}</span>
              <h1 className="ptitle" style={{ marginTop: 14 }}>
                Link sent
              </h1>
              <p className="pmeta" style={{ marginTop: 6 }}>
                {sentTo ? (
                  <span style={{ overflowWrap: "anywhere" }}>
                    To <b>{sentTo}</b>
                  </span>
                ) : null}
                <span>Single use</span>
                <span>Expires in 15 min</span>
              </p>
              <p className="smeta">
                If that address can sign in, the link is on its way. Open it on this device.{heldSent ? " Your part checks after sign-in." : ""}
              </p>
            </div>
            <div className="sent">
              <div className="kv" style={{ padding: 0 }}>
                {heldSent ? <><span>Part</span><b>Held on this device</b></> : null}
                {tierShort ? (
                  <>
                    <span>Free checks</span>
                    <b>{tierShort}</b>
                  </>
                ) : null}
              </div>
              {submission.problem && <p role="alert" className="err">{submission.problem}</p>}
              <button
                className="btn big"
                type="button"
                onClick={() => void returnToEmail(false)}
              >
                Change email
              </button>
              <p style={{ margin: 0, color: "var(--ink3)", fontSize: 13, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                Not there? Check spam.
                <button
                  className="btn ghost sm"
                  type="button"
                  style={{ height: 28, padding: "0 6px" }}
                  onClick={() => void returnToEmail(true)}
                >
                  Resend
                </button>
              </p>
            </div>
          </div>
        )}
      </aside>
    </main>
  );
}
