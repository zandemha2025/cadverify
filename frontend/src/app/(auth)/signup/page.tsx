import { SignupEmailForm } from "@/components/site/signup-email-form";
import { SiteShell } from "@/components/site/site-shell";
import { SiteSessionBoundary } from "@/components/site/site-session";
import { siteFonts } from "@/lib/site/fonts";
import { Suspense } from "react";
import { AuthFrame, AuthTextLink } from "@/components/auth/auth-frame";
import { challengeSiteKey, publicPasswordSignupEnabled } from "@/lib/public-signup";
import { SignupForm } from "./signup-form";
import { getPlans } from "@/lib/plans";
import { UI_V4 } from "@/lib/ui-v4-flag";
import { V4ManagedAccess, V4SignUp } from "@/components/v4/moments/sign-up";

export const dynamic = "force-dynamic";

export default async function SignupPage() {
  const publicPasswordSignup = publicPasswordSignupEnabled(
    process.env.PUBLIC_PASSWORD_SIGNUP_ENABLED,
    process.env.RELEASE,
  );
  const magicEnabled = process.env.MAGIC_LINK_UI_ENABLED === "1" &&
    Boolean(challengeSiteKey(process.env.TURNSTILE_SITE_KEY, process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY));
  const ssoLoginPath = (process.env.SSO_LOGIN_PATH || "").trim();
  if (magicEnabled && !publicPasswordSignup) {
    const signup = (
      <section className="cv-signup-page cv-wrap">
        <h1>Try ScaleCAD free.</h1>
        <p>Enter your email and we’ll send you a link to sign in. No password needed.</p>
        <SignupEmailForm />
      </section>
    );
    // The parent layout persists when the visitor follows a link from /login.
    if (UI_V4) return (
      <SiteSessionBoundary>
        <main id="main" className={`cv-site ${siteFonts}`}>{signup}</main>
      </SiteSessionBoundary>
    );
    return <SiteShell>{signup}</SiteShell>;
  }
  if (UI_V4) {
    if (publicPasswordSignup) {
      const { free } = await getPlans();
      const phoneNeeded = ["1", "true", "yes", "on"].includes((process.env.SMS_VERIFICATION_REQUIRED || "").trim().toLowerCase());
      return <Suspense fallback={null}><V4SignUp freeChecks={{ work: free.work_checks, personal: free.personal_checks }} ssoLoginPath={ssoLoginPath || undefined} phoneNeeded={phoneNeeded} /></Suspense>;
    }
    return <V4ManagedAccess ssoLoginPath={ssoLoginPath || undefined} />;
  }
  if (publicPasswordSignup) {
    const { free } = await getPlans();
    return <Suspense fallback={<p>Loading account form…</p>}><SignupForm freeChecks={{ work: free.work_checks, personal: free.personal_checks }} /></Suspense>;
  }

  return (
    <AuthFrame
      eyebrow="Managed access"
      title="Contact your organization administrator"
      body="Accounts in this environment are provisioned through the approved identity provider."
      footer={<AuthTextLink href="/login">Back to login</AuthTextLink>}
    >
      {ssoLoginPath && (
        <a href={ssoLoginPath} style={{ display: "block", width: "100%", borderRadius: 999, background: "#f5f5f7", color: "#050506", padding: "13px 18px", textAlign: "center", textDecoration: "none", fontSize: 14, fontWeight: 500 }}>
          Continue with enterprise SSO
        </a>
      )}
    </AuthFrame>
  );
}
