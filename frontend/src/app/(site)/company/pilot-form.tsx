"use client";

import * as React from "react";
import { ArrowUpRight } from "lucide-react";
import { TurnstileWidget } from "@/components/auth/turnstile-widget";
import { track } from "@/lib/analytics";
import { pilotSubmission, type PilotSubmission } from "@/lib/public-signup";
import { PILOT_WORKFLOWS } from "@/lib/site/navigation";

function errorMessage(data: unknown, fallback: string): string {
  if (data && typeof data === "object") {
    const value = data as { detail?: { message?: string }; message?: string };
    return value.detail?.message ?? value.message ?? fallback;
  }
  return fallback;
}

export function PilotForm({ initialWorkflow }: { initialWorkflow?: string }) {
  const [siteKey, setSiteKey] = React.useState<string | null>(null);
  const [securityReady, setSecurityReady] = React.useState(false);
  const [securityAttempt, retrySecurity] = React.useState(0);
  const [turnstileToken, setTurnstileToken] = React.useState<string | null>(null);
  const [turnstileReset, setTurnstileReset] = React.useState(0);
  const [nonce, setNonce] = React.useState<string | undefined>();
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [receipt, setReceipt] = React.useState<string | null>(null);
  const previous = React.useRef<PilotSubmission | null>(null);
  const pending = React.useRef(false);

  React.useEffect(() => {
    setNonce(document.querySelector<HTMLScriptElement>("script[nonce]")?.nonce || undefined);
    const controller = new AbortController();
    let live = true;
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    fetch("/api/pilot/request", { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        const data = await res.json();
        if (!live) return;
        const key = data?.turnstileSiteKey;
        if (!res.ok || (key !== null && (typeof key !== "string" || !key.trim()))) {
          throw new Error("Missing security settings");
        }
        setSiteKey(key);
        setSecurityReady(true);
      })
      .catch(() => {
        if (live) setError("The security check couldn’t load. Try again or email us directly.");
      })
      .finally(() => window.clearTimeout(timeout));
    return () => {
      live = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [securityAttempt]);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending.current || receipt) return;
    if (!securityReady) {
      setError("The form is still loading. Please try again in a moment.");
      return;
    }
    if (siteKey && !turnstileToken) {
      setError("Complete the security check first.");
      return;
    }
    const formElement = e.currentTarget;
    const form = new FormData(formElement);
    const submission = pilotSubmission(form, previous.current);
    if (!submission) {
      const extra = formElement.elements.namedItem("website");
      if (extra instanceof HTMLInputElement && extra.value) {
        extra.value = "";
        setError("An extra field was filled in automatically. We cleared it. Review your details and send again.");
        return;
      }
      setError("Enter your work email, company and question, then choose a workflow.");
      return;
    }
    previous.current = submission;
    pending.current = true;
    setSubmitting(true);
    setError(null);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 30_000);
    try {
      const res = await fetch("/api/pilot/request", {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          ...submission,
          deployment: "undecided",
          turnstileToken,
          website: String(form.get("website") || ""),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(errorMessage(data, "Could not send the request. Please try again."));
        if (siteKey) setTurnstileReset((value) => value + 1);
        return;
      }
      if (data?.status !== "received" || data.receipt !== submission.requestId)
        throw new Error("Unconfirmed pilot receipt");
      setReceipt(submission.requestId);
      previous.current = null;
      track("pilot_request_received");
      formElement.reset();
    } catch {
      setError("We couldn’t confirm your request. Retry with the same details to check the original request. Editing the details sends a new request.");
      if (siteKey) setTurnstileReset((value) => value + 1);
    } finally {
      window.clearTimeout(timeout);
      pending.current = false;
      setSubmitting(false);
    }
  }

  return (
    <form className="cv-pilot-form" onSubmit={onSubmit} aria-label="Plan a pilot">
      <h3>Tell us what you need to decide.</h3>
      <p id="pilot-data-notice">Describe the decision in general terms. Leave out restricted CAD, file links and confidential supplier prices. After you send the form, you’ll see a receipt number. <a href="/security#review">Review data handling</a> before sharing files.</p>
      {receipt ? <div role="status" className="cv-form-note">
        <p>Request received and recorded.</p>
        <p>Keep this receipt if you contact us about your request.</p>
        <p>CV-{receipt}</p>
      </div> : <>
        <div className="cv-form-fields">
          <label>Work email<input name="email" disabled={submitting} type="email" autoComplete="email" required maxLength={254} placeholder="you@company.com" /></label>
          <label>Company<input name="company" disabled={submitting} autoComplete="organization" required maxLength={120} placeholder="Your company" /></label>
          <label>What are you working on?<select name="workflow" disabled={submitting} defaultValue={PILOT_WORKFLOWS.includes(initialWorkflow ?? "") ? initialWorkflow : PILOT_WORKFLOWS[0]}>{PILOT_WORKFLOWS.map(workflow => <option key={workflow}>{workflow}</option>)}</select></label>
          <label>Your question<textarea name="what" disabled={submitting} aria-describedby="pilot-data-notice" required maxLength={1900} placeholder="Which processes are you comparing? What decision do you need to make?" /></label>
          <label aria-hidden="true" style={{ position: "absolute", left: "-10000px", width: 1, height: 1, overflow: "hidden" }}>
            Website<input name="website" tabIndex={-1} autoComplete="off" />
          </label>
        </div>
        {siteKey && <TurnstileWidget siteKey={siteKey} nonce={nonce} resetSignal={turnstileReset} onToken={setTurnstileToken} />}
        {error && <p role="alert" className="cv-form-note">{error}</p>}
        {!securityReady && (error
          ? <button type="button" className="cv-text-link" onClick={() => {
              setError(null);
              retrySecurity(value => value + 1);
            }}>Retry security check</button>
          : <p role="status" className="cv-form-note">Loading security check…</p>)}
        <button className="cv-button" type="submit" disabled={submitting || !securityReady || Boolean(siteKey && !turnstileToken)}>
          {submitting ? "Sending…" : "Send request"} <ArrowUpRight size={17} aria-hidden="true" />
        </button>
      </>}
      <p className="cv-form-note">See our <a href="/privacy">privacy notice</a>.</p>
      <a className="cv-text-link" href="mailto:nazeem@scalecad.ai">Email nazeem@scalecad.ai</a>
    </form>
  );
}
