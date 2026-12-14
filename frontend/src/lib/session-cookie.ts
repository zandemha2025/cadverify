export const SESSION_COOKIE = "dash_session";
export const SESSION_CONFLICT =
  "We found two sign-ins for this site. To protect your files, we stopped before opening a workspace. " +
  "Close other ScaleCAD tabs, clear site data for ScaleCAD, then sign in again.";

export function conflictingSessions(raw: string | null): boolean {
  return conflictingCookies(raw, SESSION_COOKIE);
}

// A host-only cookie and a parent-domain cookie can both reach us. The Cookie
// header has no scope metadata, so choosing the first or last could switch users.
export function conflictingCookies(raw: string | null, name: string): boolean {
  if (!raw) return false;
  let first: string | undefined;
  for (const field of raw.split(";")) {
    const separator = field.indexOf("=");
    if (separator < 0 || field.slice(0, separator).trim() !== name) continue;
    const value = field.slice(separator + 1).trim();
    if (first !== undefined && first !== value) return true;
    first = value;
  }
  return false;
}
