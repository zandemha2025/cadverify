"use client";

/**
 * Create account (board X12: signup, managed, email-link only), behind UI_V4.
 * Same rules as today's signup: the password form only when public password
 * signup is on (POST /api/auth/signup). The signup API treats a phone as
 * a customer contact. Only the signed-in phone check collects a number for
 * verification. Other accounts start from an email link or identity provider.
 *
 * From an invite link (`?invite=`): the card names the organization, the role
 * and who sent it, the invited address is filled in and can't be changed, and
 * there's no free-check pitch. Creating the
 * account accepts the invite and makes that org active, so the person lands
 * in it (through two-step setup when the org requires it).
 */
import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { authErrorMessage } from "@/lib/api-recovery";
import { identifyAccount, signupMetadata, track } from "@/lib/analytics";
import { useAuthSubmission } from "@/components/auth/use-auth-submission";
import { safeLocalPath } from "@/lib/safe-return-path";
import { Chip } from "../ui";
import { AuthCard, CardField } from "./auth-card";
import { SignupDataNote } from "@/components/site/signup-data-note";
import { twoStepHref } from "@/components/two-step/href";
import { adoptTyped } from "./early-typing";
import { emailTier, offersFreeChecks, tierHint } from "./email-tier";
import { FREE_CHECK_DETAILS } from "../check-allowance";
import type { SignupLimits } from "@/lib/plans";
import { V4_HOME, v4Landing } from "./landing";
import { inviteNext } from "./invite-next";
import { fetchInviteSummary, inviteTokenFrom, inviterLine, roleMeans, roleWord, type SummaryResult } from "./invite-summary";
import { R } from "../routes";
import "./moments.css";

export function V4SignUp({
  freeChecks,
  ssoLoginPath,
}: {
  freeChecks: SignupLimits;
  ssoLoginPath?: string;
}) {
  const params = useSearchParams();
  const asked = params.get("next");
  const inviteToken = inviteTokenFrom(params.get("invite"), asked);
  const [checked, setChecked] = React.useState<{ token: string; result: SummaryResult } | null>(null);
  const result = inviteToken && checked?.token === inviteToken ? checked.result : null;
  const waitingForInvite = Boolean(inviteToken && !result);
  const invite = result?.ok ? result.summary : null;
  const inviteProblem = result && !result.ok ? result.message : null;
  const next = v4Landing(safeLocalPath(asked, V4_HOME));
  const explicitNext = asked && next !== V4_HOME ? next : null;
  const [hydrated, setHydrated] = React.useState(false);
  const [email, setEmail] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const submission = useAuthSubmission();
  const busy = submission.busy;
  const formRef = React.useRef<HTMLFormElement>(null);

  React.useEffect(() => {
    // The allowance hint follows typing. The form owns the submitted values.
    adoptTyped(formRef.current, { email: setEmail });
    setHydrated(true);
  }, []);

  React.useEffect(() => {
    if (!inviteToken) return;
    let live = true;
    void fetchInviteSummary(inviteToken).then((result) => {
      if (live) setChecked({ token: inviteToken, result });
    });
    return () => {
      live = false;
    };
  }, [inviteToken]);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || waitingForInvite) return;
    const fields = new FormData(e.currentTarget);
    const address = invite?.email ?? String(fields.get("email") ?? "");
    const password = String(fields.get("password") ?? "");
    setEmail(address);
    setError(null);
    try {
      const res = await submission.post("password", () => fetch("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: address,
          password,
          ...signupMetadata(),
          ...(invite && inviteToken ? { invite_token: inviteToken } : {}),
        }),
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
      if (invite && inviteToken) {
        // Joined (or not, and the accept page says why).
        const joined = data.invite && typeof data.invite.org_id === "string";
        const after = joined ? inviteNext(new URLSearchParams(asked?.split("?")[1] ?? "").get("next")) ?? `${R.parts}?joined=1` : `/orgs/accept?token=${encodeURIComponent(inviteToken)}`;
        // The organization requires two-step sign-in: set it up first. When the
        // join ended the session and no setup step came back, sign in again.
        window.location.href = data.two_step ? twoStepHref(after) : data.signed_out ? `/login?next=${encodeURIComponent(after)}` : after;
        return;
      }
      window.location.href = next;
    } catch {
      setError("Could not connect. Please try again in a moment.");
    }
  }

  const hint = tierHint(email, freeChecks);
  const badge = <Chip tone={hint.tone}>{hint.chip}</Chip>;
  const org = invite?.org_name || "the organization";
  const meta = invite
    ? [`Joining ${org}`, `Role: ${roleWord(invite.role)}`, inviterLine(invite)].filter((x): x is string => Boolean(x))
    : inviteToken
      ? ["Organization invite"]
      : ["No credit card required"];
  return (
    <AuthCard
      label="Create account"
      title="Create account"
      meta={[...meta, <Link key="privacy" href="/privacy#collect">Account privacy</Link>]}
      error={error ?? (inviteProblem ? `${inviteProblem} You can still create an account; ask your admin for a new invite.` : null)}
      note={invite ? roleMeans(invite.role, org) : null}
      busy={busy}
      actions={
        <button className="btn ink" type="submit" form="v4-signup" disabled={!hydrated || busy || waitingForInvite} aria-busy={busy}>
          {busy ? "Creating account…" : "Create account"}
        </button>
      }
      links={
        <>
          {ssoLoginPath ? <a href={ssoLoginPath}>Sign in with your company account</a> : null}
          <Link href={`/login${explicitNext ? `?next=${encodeURIComponent(explicitNext)}` : ""}`}>Have an account? Sign in</Link>
        </>
      }
    >
      <form id="v4-signup" method="post" ref={formRef} className="form" onSubmit={submit}>
        {waitingForInvite ? <p className="smeta" role="status">Checking your invitation…</p> : null}
        <CardField
          key={invite ? "invited" : "personal"}
          id="email"
          name="email"
          label="Email"
          type="email"
          autoComplete="email"
          required
          maxLength={320}
          placeholder="you@company.com"
          defaultValue={invite?.email}
          disabled={waitingForInvite}
          readOnly={!!invite}
          hint={invite ? "The invited address. Only it can accept." : undefined}
          onChange={(e) => setEmail(e.target.value)}
          onBlur={(e) => setEmail(e.target.value)}
        />
        {inviteToken ? null : (
          <div className="chipline" aria-live="polite">
            {offersFreeChecks(freeChecks, emailTier(email)) ? (
              <details className="check-count">
                <summary>{badge}<span>What counts?</span></summary>
                <p>{FREE_CHECK_DETAILS}</p>
              </details>
            ) : badge}
            <span>{hint.text}</span>
          </div>
        )}
        {/* HTML counts UTF-16 units; allow two per server-validated code point. */}
        <CardField
          id="password"
          name="password"
          label="Password"
          type="password"
          autoComplete="new-password"
          required
          maxLength={256}
          hint="8–128 characters, with a letter and a number"
        />
        <SignupDataNote />
      </form>
    </AuthCard>
  );
}

/** Accounts here come from the organization's identity provider. */
export function V4ManagedAccess({ ssoLoginPath }: { ssoLoginPath?: string }) {
  return (
    <AuthCard
      label="Managed access"
      title="Managed access"
      meta={["Accounts come from your identity provider"]}
      info={[["Need access", "Ask your organization admin"]]}
      actions={
        ssoLoginPath ? (
          <a className="btn ink" href={ssoLoginPath}>
            Sign in with SSO
          </a>
        ) : null
      }
      links={<Link href="/login">Back to sign in</Link>}
    />
  );
}

/** Production accounts start from a single-use email link. */
export function V4EmailLinkSignUp() {
  return (
    <AuthCard
      label="Create account"
      title="Create account"
      meta={["Starts with a single-use email link", "Add a password later in Security", <Link key="privacy" href="/privacy#collect">Account privacy</Link>]}
      actions={
        <Link className="btn ink" href="/login#magic-link">
          Continue with email
        </Link>
      }
      links={<Link href="/login">Have an account? Sign in</Link>}
    >
      <div className="form"><SignupDataNote /></div>
    </AuthCard>
  );
}
