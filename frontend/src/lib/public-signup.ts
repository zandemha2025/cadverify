const TRUTHY = new Set(["1", "true", "yes", "on"]);
const DEV_RELEASES = new Set(["", "dev", "development", "local", "test", "ci"]);

/** Keep the signup surface aligned with the API's environment-boolean parser. */
export function publicPasswordSignupEnabled(
  rawOverride: string | undefined,
  rawRelease: string | undefined,
): boolean {
  const release = (rawRelease || "dev").trim().toLowerCase();
  const released = !DEV_RELEASES.has(release);
  const override = rawOverride?.trim().toLowerCase();
  if (override === undefined) return !released;
  return TRUTHY.has(override);
}

/** Sign-in, signup and password reset all use the web server’s configured methods. */
export function passwordAccess(env: Readonly<Record<string, string | undefined>>) {
  const mode = env.AUTH_MODE?.trim().toLowerCase();
  // A released API with no method configured won't accept passwords.
  const localDefault = !mode && DEV_RELEASES.has((env.RELEASE ?? "").trim().toLowerCase());
  const override = env.PASSWORD_LOGIN_ENABLED?.trim().toLowerCase();
  const signIn = override === undefined ? localDefault || mode === "password" || mode === "hybrid" : TRUTHY.has(override);
  return { signIn, signUp: signIn && publicPasswordSignupEnabled(env.PUBLIC_PASSWORD_SIGNUP_ENABLED, env.RELEASE) };
}

/** The marketing form must offer the authentication method this server enables. */
export function siteSignupMethod(siteKey: string, passwordSignup: boolean): "magic" | "password" | "managed" {
  return siteKey ? "magic" : passwordSignup ? "password" : "managed";
}

/** Public widget key. A server can set it at runtime or use the public build value. */
export function challengeSiteKey(runtime: string | undefined, published: string | undefined): string {
  return runtime?.trim() || published?.trim() || "";
}

export function pilotSettings(release: string | undefined, runtime: string | undefined, published: string | undefined) {
  const key = challengeSiteKey(runtime, published);
  if (!DEV_RELEASES.has((release ?? "").trim().toLowerCase()) && (key.length < 10 || /\s/.test(key))) return null;
  return { turnstileSiteKey: key || null };
}

export type PilotSubmission = { requestId: string; email: string; company: string; what: string };

/** The server treats a request ID as a receipt, even when the response was lost. */
export function pilotSubmission(form: FormData, previous: PilotSubmission | null): PilotSubmission | null {
  // The API silently discards a filled trap. Never show a receipt for that path.
  if (form.get("website")) return null;
  const value = (name: string) => String(form.get(name) ?? "").trim();
  const email = value("email");
  const company = value("company");
  const workflow = value("workflow");
  const question = value("what");
  if (!email || !company || !workflow || !question) return null;
  const what = workflow + ": " + question;
  if (previous?.email === email && previous.company === company && previous.what === what) return previous;
  return { requestId: crypto.randomUUID(), email, company, what };
}
