import type { SignupLimits } from "@/lib/plans";
import { FREE_PERIOD } from "../check-allowance.ts";

/**
 * Which free-check tier an email address falls in, for the live hint on the
 * sign-in and sign-up forms. Mirrors backend/src/auth/email_tiers.py (the
 * server decides; this only predicts what it will say). `null` until the text
 * looks like an address.
 */
export const PERSONAL_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  "gmail.com", "googlemail.com",
  "outlook.com", "hotmail.com", "hotmail.co.uk", "live.com", "msn.com", "passport.com",
  "yahoo.com", "yahoo.co.uk", "yahoo.ca", "yahoo.com.au", "yahoo.co.in", "yahoo.fr", "yahoo.de", "ymail.com", "rocketmail.com",
  "icloud.com", "me.com", "mac.com",
  "aol.com", "aim.com",
  "proton.me", "protonmail.com", "pm.me",
  "tuta.io", "tutanota.com", "tutamail.com",
  "fastmail.com", "fastmail.fm",
  "gmx.com", "gmx.net", "gmx.de", "web.de",
  "mail.com", "email.com", "zoho.com", "zohomail.com",
  "yandex.com", "yandex.ru", "mail.ru",
  "qq.com", "163.com", "126.com", "sina.com", "foxmail.com",
  "naver.com", "hanmail.net", "daum.net",
  "comcast.net", "verizon.net", "att.net", "sbcglobal.net", "bellsouth.net", "cox.net", "charter.net", "earthlink.net",
  "hey.com", "duck.com", "mailfence.com", "hushmail.com", "inbox.com", "rediffmail.com",
  "btinternet.com", "orange.fr", "free.fr", "laposte.net", "libero.it", "t-online.de",
]);

export type EmailTier = "work" | "personal";

export function emailTier(email: string): EmailTier | null {
  const text = email.trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(text)) return null;
  const domain = text.slice(text.lastIndexOf("@") + 1).toLowerCase().replace(/\.+$/, "");
  return PERSONAL_EMAIL_DOMAINS.has(domain) ? "personal" : "work";
}

const UNKNOWN = "Check your workspace for your allowance.";

const TEXTS_UNAVAILABLE = "Free checks need a phone code. ScaleCAD can’t send text messages right now. You can still open your workspace.";

function deliveryBlocked(free: SignupLimits) {
  return free.phoneRequired === true && free.phoneAvailable === false && (free.work !== 0 || free.personal !== 0);
}

export function offersFreeChecks(free: SignupLimits, tier: EmailTier | null = null): boolean {
  return !deliveryBlocked(free) && Boolean(tier ? free[tier] : free.work && free.personal);
}

function upTo(count: number) {
  return `Up to ${count} free check${count === 1 ? "" : "s"}`;
}

function phoneNotice(free: SignupLimits) {
  if (free.phoneRequired === true) return " Verify your phone before your first free check.";
  if (free.phoneRequired === null) return " Phone verification may apply.";
  return "";
}

export function freeCheckLimits(free: SignupLimits): string {
  if (deliveryBlocked(free)) return TEXTS_UNAVAILABLE;
  const limits = allowanceText(free);
  return free.work === 0 && free.personal === 0 ? limits : limits + phoneNotice(free);
}

function allowanceText({ work, personal }: SignupLimits): string {
  if (work === null || personal === null) return UNKNOWN;
  if (!work && !personal) return "New accounts don’t include free part checks.";
  if (!work || !personal) return `${upTo(work || personal)} per ${work ? "work" : "personal"} email only. ${FREE_PERIOD}`;
  return `${upTo(work)} per work email or ${personal} per personal email. ${FREE_PERIOD}`;
}

/** The email predicts a limit. Only the signed-in account knows the balance. */
export function tierHint(email: string, free: SignupLimits): { tone: "ok" | "warn" | "unk"; chip: string; text: string } {
  const tier = emailTier(email);
  if (deliveryBlocked(free) && (!tier || free[tier] !== 0)) return { tone: "warn", chip: "Checks on hold", text: TEXTS_UNAVAILABLE };
  if (!tier) return { tone: "unk", chip: offersFreeChecks(free) ? "Free to start" : "Part checks", text: freeCheckLimits(free) };
  const limit = free[tier];
  if (limit === null) return { tone: "unk", chip: "Part checks", text: UNKNOWN + phoneNotice(free) };
  if (limit === 0) return { tone: "warn", chip: "No free checks", text: `This applies to new accounts with a ${tier} email.` };
  return {
    tone: tier === "work" ? "ok" : "warn",
    chip: upTo(limit),
    text: `${tier === "work" ? "Work" : "Personal"} email. ${FREE_PERIOD}` + phoneNotice(free),
  };
}
