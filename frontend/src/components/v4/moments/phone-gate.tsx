"use client";

/**
 * Phone check (board X2): one text, one code, then the free checks start. Same
 * calls as today's gate: POST /account/phone/start { phone } and
 * POST /account/phone/check { phone, code }. The server owns every rule (one
 * number per account, 5 codes an hour, code expiry); this shows its answers.
 *
 * The number typed at sign-up is used: when sign-up already sent the code, the
 * check opens on "Enter code"; otherwise the number on the account
 * (GET /account/phone) is filled in.
 *
 * `<PhoneSteps>` is the content (number, code, done) for any sheet that holds
 * the work the check waits on, so nothing picked there is lost:
 * - `onVerified()`   called once the number is verified (usage is refreshed for you).
 * - `onContinue()`   optional; the done step shows a button that calls it.
 * - `continueLabel`  that button's text (default "Open part").
 *
 * `<PhoneGate>` is the sheet (an `<aside class="sheet">`) around the steps.
 * `<PhoneGateView>` is the whole screen: the waiting part on the stage plus the sheet.
 * Same props, plus `fileName` (the part that checks after verification, if any).
 */
import * as React from "react";
import { accountPhone, PHONE_WORKSPACE_CHANGED } from "@/lib/account-phone";
import { apiProblemDetail } from "@/lib/api-recovery";
import { useAuth } from "@/components/ui/auth-provider";
import { cx } from "../ui";
import { useUsage } from "./out-of-checks";
import { RESEND_S, clearSignupPhone, gateStart, readSignupPhone, sessionStore } from "./signup-phone";
import "./moments.css";

const BOXES = 6;
/** What the phone check says it is for, everywhere it is asked. */
export const PHONE_WHY = "Needed for free checks: we text you a code once";

function mmss(s: number): string {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

type StepsProps = {
  onVerified: () => void;
  onContinue?: () => void;
  continueLabel?: string;
  /** The title's heading level: 1 on its own screen, 2 inside another sheet. */
  level?: 1 | 2;
};

export function PhoneGate(props: Omit<StepsProps, "level">) {
  return (
    <aside className="sheet" aria-label="Verify your phone">
      <PhoneSteps {...props} level={1} />
    </aside>
  );
}

export function PhoneSteps(props: StepsProps) {
  const { user } = useAuth();
  if (!user) return <p role="alert">Sign in again to verify your phone.</p>;
  return <AccountPhoneSteps key={user.id} userId={user.id} {...props} />;
}

function AccountPhoneSteps({ userId, onVerified, onContinue, continueLabel = "Open part", level = 1 }: StepsProps & { userId: number }) {
  const usage = useUsage();
  const [step, setStep] = React.useState<"phone" | "code" | "done">("phone");
  const [phone, setPhone] = React.useState("");
  const [code, setCode] = React.useState("");
  const [working, setWorking] = React.useState(false);
  const [lookingUp, setLookingUp] = React.useState(true);
  const [changed, setChanged] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [badCode, setBadCode] = React.useState(false);
  const [left, setLeft] = React.useState(0);
  const typed = React.useRef(false);

  function stopOnAccountChange() {
    clearSignupPhone();
    setChanged(true);
  }

  React.useEffect(() => {
    let live = true;
    accountPhone(userId)
      .catch(() => null)
      .then((reply) => {
        if (!live) return;
        setLookingUp(false);
        if (reply?.workspaceChanged) return stopOnAccountChange();
        if (typed.current) return;
        const onFile = reply?.ok && typeof reply.data?.phone === "string" ? reply.data.phone : null;
        const start = gateStart(readSignupPhone(sessionStore(), userId), onFile);
        setStep(start.step);
        setPhone(start.phone);
        setError(start.error);
        setLeft(start.resendIn);
      });
    return () => {
      live = false;
    };
  }, [userId]);
  const tried = React.useRef("");
  const codeRef = React.useRef<HTMLInputElement>(null);
  const phoneRef = React.useRef<HTMLInputElement>(null);
  const doneRef = React.useRef<HTMLHeadingElement>(null);

  React.useEffect(() => {
    if (step !== "code" || left <= 0) return;
    const t = window.setTimeout(() => setLeft((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [step, left]);

  const verified = React.useCallback(() => {
    clearSignupPhone();
    setStep("done");
    setError(null);
    window.dispatchEvent(new Event("proofshape:usage-changed"));
    onVerified();
  }, [onVerified]);

  // Move focus with the step, but never on first render (the host decides that).
  const shown = React.useRef(step);
  React.useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    if (step === "code") codeRef.current?.focus();
    if (step === "phone") phoneRef.current?.focus();
    if (step === "done") doneRef.current?.focus();
  }, [step]);

  async function send() {
    if (working) return;
    setError(null);
    setBadCode(false);
    setWorking(true);
    try {
      const res = await accountPhone(userId, { phone });
      if (res.workspaceChanged) return stopOnAccountChange();
      if (res.ok && res.data?.status === "verified") verified();
      else if (res.ok) {
        setStep("code");
        setCode("");
        tried.current = "";
        setLeft(RESEND_S);
      } else setError(apiProblemDetail(res.data) ?? "We couldn't send a text. Try again.");
    } catch {
      setError("We couldn't send a text. Check your connection and try again.");
    } finally {
      setWorking(false);
    }
  }

  async function check(value = code) {
    if (working || value.length < 4) return;
    tried.current = value;
    setError(null);
    setBadCode(false);
    setWorking(true);
    try {
      const res = await accountPhone(userId, { phone, code: value });
      if (res.workspaceChanged) return stopOnAccountChange();
      if (res.ok) verified();
      else {
        setError(apiProblemDetail(res.data) ?? "That code didn't work. Check it and try again.");
        setBadCode(true);
      }
    } catch {
      setError("We couldn't check the code. Check your connection and try again.");
    } finally {
      setWorking(false);
    }
  }

  if (changed) {
    return (
      <div className="form">
        <p role="alert">{PHONE_WORKSPACE_CHANGED}</p>
        <button className="btn ink" type="button" onClick={() => window.location.reload()}>Reload workspace</button>
      </div>
    );
  }

  const lead =
    step === "phone"
      ? ["Verify your phone", PHONE_WHY]
      : step === "code"
        ? ["Enter code", `Code for ${phone}`]
        : ["Phone verified", usage?.cap ? `${usage.cap} free checks · ${usage.tier === "personal" ? "personal" : "work"} email` : "Free checks unlocked"];
  const boxes = Math.max(BOXES, Math.min(10, code.length));
  const canConfirm = code.length >= 4 && !working;

  const Title = level === 1 ? "h1" : "h2";
  return (
    <>
      <div className="top" style={{ borderBottom: 0, paddingBottom: 8 }}>
        <Title className={level === 1 ? "ptitle" : "stitle"} ref={doneRef} tabIndex={-1} style={{ outline: "none" }}>
          {lead[0]}
        </Title>
        <p className="pmeta" style={{ marginTop: 6 }}>
          <span style={{ overflowWrap: "anywhere" }}>{lead[1]}</span>
        </p>
      </div>
      <div className="prog" aria-hidden="true">
        <i className="on" />
        <i className={cx(step !== "phone" && "on")} />
        <i className={cx(step === "done" && "on")} />
      </div>

      {step === "phone" ? (
        <form
          className="form swap"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <label className="field">
            Mobile number
            <input
              ref={phoneRef}
              id="mo-phone-number"
              aria-busy={lookingUp}
              type="tel"
              autoComplete="tel"
              inputMode="tel"
              required
              maxLength={32}
              placeholder="+1 555 123 4567"
              value={phone}
              aria-invalid={error ? true : undefined}
              aria-describedby="mo-phone-help"
              onChange={(e) => {
                typed.current = true;
                setPhone(e.target.value);
              }}
            />
          </label>
          <span className="hintx" id="mo-phone-help">
            Include the country code, e.g. +1 555 123 4567
          </span>
          {error ? (
            <p className="err" role="alert">
              {error}
            </p>
          ) : null}
          <button className="btn ink big" type="submit" disabled={working || !phone.trim()}>
            {working ? "Sending…" : "Send code"}
          </button>
          <button
            className="btn ghost sm"
            type="button"
            disabled={working || !phone.trim()}
            onClick={() => { setError(null); setStep("code"); }}
          >
            I already have a code
          </button>
        </form>
      ) : null}

      {step === "code" ? (
        <form
          className="form swap"
          onSubmit={(e) => {
            e.preventDefault();
            void check();
          }}
        >
          <div className={cx("boxes", badCode && "bad")} style={{ gridTemplateColumns: `repeat(${boxes}, minmax(0,1fr))` }}>
            {Array.from({ length: boxes }, (_, i) => (
              <span key={i} className={cx(!badCode && i === Math.min(code.length, boxes - 1) && "on")} aria-hidden="true">
                {code[i] ?? ""}
              </span>
            ))}
            <input
              ref={codeRef}
              id="mo-phone-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{4,10}"
              maxLength={10}
              value={code}
              aria-label="Code from the text"
              aria-invalid={badCode ? true : undefined}
              aria-describedby={error ? "mo-code-err" : undefined}
              onChange={(e) => {
                const v = e.target.value.replace(/\D/g, "").slice(0, 10);
                setCode(v);
                setBadCode(false);
                if (v.length === BOXES && tried.current !== v) void check(v);
              }}
            />
          </div>
          {error ? (
            <p className="err" role="alert" id="mo-code-err">
              {error}
            </p>
          ) : null}
          <button className="btn ink big" type="submit" aria-disabled={!canConfirm}>
            {working ? "Checking…" : "Confirm"}
          </button>
          <div className="row">
            <button
              className="btn ghost sm"
              type="button"
              aria-disabled={left > 0 || working}
              onClick={() => {
                if (left <= 0 && !working) void send();
              }}
            >
              {left > 0 ? `Resend in ${mmss(left)}` : "Resend"}
            </button>
            <button
              className="btn ghost sm"
              type="button"
              onClick={() => {
                clearSignupPhone();
                setStep("phone");
                setCode("");
                setError(null);
                setBadCode(false);
              }}
            >
              Change number
            </button>
          </div>
          <span className="hintx">Up to 5 codes an hour</span>
        </form>
      ) : null}

      {step === "done" ? (
        <div className="form swap" role="status">
          <span className="done" aria-hidden="true">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
              <path d="m5 12.5 4.5 4.5L19 7.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <div className="kv" style={{ padding: 0 }}>
            <span>Phone</span>
            <b className="num">{phone || "Verified"}</b>
            <span>Free checks</span>
            <b>{usage?.cap ? `${usage.cap}, ${usage.tier === "personal" ? "personal" : "work"} email` : "Unlocked"}</b>
          </div>
          {onContinue ? (
            <button className="btn ink big" type="button" onClick={onContinue}>
              {continueLabel}
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="why">
        <b>One number per account</b>
        <span>Free checks are per person, so a number can be linked to one ScaleCAD account.</span>
      </div>
    </>
  );
}

/** The whole X2 screen: the part waiting on the stage, the phone sheet on the right. */
export function PhoneGateView({
  fileName,
  onVerified,
  onContinue,
  continueLabel,
}: {
  fileName?: string | null;
  onVerified: () => void;
  onContinue?: () => void;
  continueLabel?: string;
}) {
  const [done, setDone] = React.useState(false);
  return (
    <main className="world mo-x2" aria-label="Verify your phone">
      <section className="stage" aria-label="Your part, waiting">
        {fileName ? (
          <div className="wait swap">
            <div className={cx("pic", !done && "dim")} aria-hidden="true">
              <span className="shade" />
              <PartGlyph />
            </div>
            <b className="ph-no-capture" data-private dir="auto">{fileName}</b>
            <span>{done ? "Ready to check" : "Checks after verification"}</span>
          </div>
        ) : (
          <div className="wait swap">
            <div className="pic dim" aria-hidden="true">
              <span className="shade" />
              <PartGlyph />
            </div>
            <b>No part waiting</b>
            <span>Check a part once your number is verified</span>
          </div>
        )}
      </section>
      <PhoneGate
        onVerified={() => {
          setDone(true);
          onVerified();
        }}
        onContinue={onContinue}
        continueLabel={continueLabel}
      />
    </main>
  );
}

/** A neutral block drawn for a part that hasn't been read yet (no geometry is claimed). */
export function PartGlyph({ size = 180 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 120 120" fill="none" aria-hidden="true">
      <path d="M60 14 102 38v44L60 106 18 82V38L60 14Z" fill="#fff" stroke="rgba(20,24,31,.28)" strokeWidth="2" strokeLinejoin="round" />
      <path d="M18 38 60 62l42-24M60 62v44" stroke="rgba(20,24,31,.22)" strokeWidth="2" strokeLinejoin="round" />
      <ellipse cx="60" cy="38" rx="12" ry="7" stroke="rgba(20,24,31,.22)" strokeWidth="2" />
    </svg>
  );
}
