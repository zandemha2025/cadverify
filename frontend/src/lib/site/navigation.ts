
export const SITE_TAGLINE = "Check your part before you make it.";
export const PILOT_HREF = "/pilot";
export const UPLOAD_HREF = "/login?next=/verify";
// "Get started" opens Create account: the password form where public sign-up is
// on, else the one-time email link (the sign-up page says which).
export const SIGNUP_HREF = "/signup";
/** Create account, then go on to `next` (a local app path). */
export function signupHref(next?: string): string {
  return next ? `${SIGNUP_HREF}?next=${encodeURIComponent(next)}` : SIGNUP_HREF;
}
export const APP_HOME_HREF = "/verify";
export const SITE_NAV = [
  { href: "/platform", label: "Platform" },
  { href: "/teams", label: "Teams" },
  { href: "/security", label: "Security" },
  { href: "/company", label: "Company" },
];

export const PILOT_WORKFLOWS = ["In-house manufacturing", "Design engineering", "Cost engineering", "Sourcing", "Shop owners", "Deployment or integration"];
