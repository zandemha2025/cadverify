
export const SITE_TAGLINE = "See what it takes to make your part.";
export const PILOT_HREF = "/pilot";
// "Get started" opens Create account: the password form where public sign-up is
// on, else the one-time email link (the sign-up page says which).
export const SIGNUP_HREF = "/signup";
/** Create account, then go on to `next` (a local app path). */
export function signupHref(next?: string): string {
  return next ? `${SIGNUP_HREF}?next=${encodeURIComponent(next)}` : SIGNUP_HREF;
}
export const APP_HOME_HREF = "/verify";
/** Keep every public entry on the same path, including managed deployments. */
export function accountEntry(signedIn: boolean, password: boolean, magic: boolean, v4: boolean) {
  if (signedIn) return { href: v4 ? "/app" : APP_HOME_HREF, label: "Open ScaleCAD" };
  if (password || magic) return { href: SIGNUP_HREF, label: "Create account" };
  return { href: "/login", label: "Sign in" };
}

export const SITE_NAV = [
  { href: "/platform", label: "Platform" },
  { href: "/teams", label: "Teams" },
  { href: "/security", label: "Security" },
  { href: "/company", label: "Company" },
];

export const PILOT_WORKFLOWS = ["In-house manufacturing", "Design engineering", "Cost engineering", "Sourcing", "Shop owners", "Deployment or integration"];
