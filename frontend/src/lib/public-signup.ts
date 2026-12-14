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
  if (!override) return !released;
  return TRUTHY.has(override);
}

/** The marketing form must offer the authentication method this server enables. */
export function siteSignupMethod(siteKey: string, passwordSignup: boolean): "magic" | "password" | "managed" {
  return siteKey ? "magic" : passwordSignup ? "password" : "managed";
}

/** Public widget key. A server can set it at runtime or use the public build value. */
export function challengeSiteKey(runtime: string | undefined, published: string | undefined): string {
  return runtime?.trim() || published?.trim() || "";
}
