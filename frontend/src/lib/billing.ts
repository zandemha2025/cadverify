/**
 * Browser helpers for self-serve Pro: start Stripe Checkout or open the
 * billing portal through the same-origin proxy. The backend owns every price
 * and entitlement; these helpers only follow the URL it returns.
 */

import { UI_V4 } from "./ui-v4-flag.ts";
import { accountHeaders } from "./workspace-binding.ts";

type Fetcher = typeof fetch;

const APP_SIGN_IN = "/login?next=%2Fapp%2Faccount%2Fbilling";
export const PRO_SIGN_IN_HREF = UI_V4 ? APP_SIGN_IN : "/login?next=%2Fhistory";
export const BILLING_CHANGED = "The signed-in account changed. Reload and check which account is open before continuing.";
export const SALES_MAILTO = "mailto:nazeem@scalecad.ai?subject=ScaleCAD%20Pro";

export type BillingStatus = {
  checkout_available: boolean;
  plan: string;
  status: string | null;
  current_period_end: string | null;
  manage_available: boolean;
  pro_monthly_checks: number;
};

export type BillingOutcome =
  | { kind: "redirect"; url: string }
  | { kind: "sign_in"; href: string }
  | { kind: "manage" }
  | { kind: "changed"; message: string }
  | { kind: "error"; message: string };

const STRIPE_HOSTS = new Set(["checkout.stripe.com", "billing.stripe.com"]);

/** Only follow Stripe-hosted pages; anything else is treated as an error. */
export function isStripeUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && STRIPE_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

function problemMessage(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const detail = (body as { detail?: unknown }).detail;
  const value = detail && typeof detail === "object" ? (detail as { message?: unknown }).message : detail ?? (body as { message?: unknown }).message;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function code(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const detail = (body as { detail?: unknown }).detail;
  const value = detail && typeof detail === "object" ? (detail as { code?: unknown }).code : (body as { code?: unknown }).code;
  return typeof value === "string" ? value : null;
}

/** A link is for the user who chose it, even if a different account signs in on another tab. */
export async function requestBillingLink(
  kind: "checkout" | "portal",
  userId: number,
  returnTo: "app" | "verify",
  fetcher: Fetcher = fetch,
): Promise<BillingOutcome> {
  const failed = kind === "checkout" ? "Checkout didn’t open." : "Billing didn’t open.";
  try {
    const res = await fetcher(`/api/proxy/billing/${kind}`, {
      method: "POST",
      headers: { ...accountHeaders(userId), "content-type": "application/json" },
      body: JSON.stringify({ return_to: returnTo }),
      redirect: "error",
    });
    const body = await res.json().catch(() => null);
    if (res.status === 401) return { kind: "sign_in", href: returnTo === "app" ? APP_SIGN_IN : "/login?next=%2Fhistory" };
    if (res.status === 409) {
      if (code(body) === "workspace_changed" || res.headers.get("x-scalecad-workspace-changed") === "1") {
        return { kind: "changed", message: BILLING_CHANGED };
      }
      if (kind === "checkout" && code(body) === "already_pro") return { kind: "manage" };
    }
    if (res.status === 200 && isStripeUrl(body?.url)) return { kind: "redirect", url: body.url };
    return { kind: "error", message: problemMessage(body) ?? failed };
  } catch {
    return { kind: "error", message: failed + " Check your connection and try again." };
  }
}

export function requestCheckout(userId: number, fetcher: Fetcher = fetch): Promise<BillingOutcome> {
  return requestBillingLink("checkout", userId, UI_V4 ? "app" : "verify", fetcher);
}

export function requestPortal(userId: number, fetcher: Fetcher = fetch): Promise<BillingOutcome> {
  return requestBillingLink("portal", userId, UI_V4 ? "app" : "verify", fetcher);
}

type BillingRead = BillingStatus | "changed" | null;
let cachedStatus: { userId: number; value: Promise<BillingRead> } | null = null;

/** Repeated controls on the same page share a lookup for the same user only. */
export async function billingStatus(userId: number, fetcher: Fetcher = fetch): Promise<BillingRead> {
  if (cachedStatus && cachedStatus.userId === userId) return cachedStatus.value;
  const value = fetcher("/api/proxy/billing", { headers: accountHeaders(userId), cache: "no-store" })
    .then((res) => res.status === 409 ? "changed" : res.ok ? res.json() : null)
    .catch(() => null);
  cachedStatus = { userId, value };
  return value;
}

export function resetBillingStatusCache(): void {
  cachedStatus = null;
}

export type ProPrice = { unit_amount: number; currency: string; interval: string };

export function formatProPrice(price: ProPrice | null | undefined): string | null {
  if (!price || !Number.isFinite(price.unit_amount) || price.unit_amount < 0) return null;
  const amount = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: price.currency.toUpperCase(),
    minimumFractionDigits: price.unit_amount % 100 === 0 ? 0 : 2,
  }).format(price.unit_amount / 100);
  const interval = price.interval === "year" ? "yr" : price.interval === "month" ? "mo" : price.interval;
  return `${amount}/${interval}`;
}

/** Public plan facts from GET /billing/plans. */
export type Plans = {
  /** catalog_parts: a work-email account's free catalog-run parts (separate from its checks). */
  free: { work_checks: number; personal_checks: number; catalog_parts: number };
  pro: { checkout_available: boolean; monthly_checks: number; price: ProPrice | null };
};

/** A public price also promises that the displayed billing interval is available. */
export function publicProPrice({ checkout_available, price }: Plans["pro"]): string | null {
  if (!checkout_available || !price || price.currency.toLowerCase() !== "usd") return null;
  if (!Number.isSafeInteger(price.unit_amount) || !["month", "year"].includes(price.interval)) return null;
  return formatProPrice(price);
}

export const FALLBACK_PLANS: Plans = {
  free: { work_checks: 15, personal_checks: 3, catalog_parts: 50 },
  pro: { checkout_available: false, monthly_checks: 50, price: null },
};

function count(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : fallback;
}

export function parsePlans(raw: unknown): Plans {
  const body = raw && typeof raw === "object" ? raw as { free?: Record<string, unknown>; pro?: Record<string, unknown> } : {};
  const price = body.pro?.price as Partial<ProPrice> | null | undefined;
  return {
    free: {
      work_checks: count(body.free?.work_checks, FALLBACK_PLANS.free.work_checks),
      personal_checks: count(body.free?.personal_checks, FALLBACK_PLANS.free.personal_checks),
      catalog_parts: count(body.free?.catalog_parts, FALLBACK_PLANS.free.catalog_parts),
    },
    pro: {
      checkout_available: body.pro?.checkout_available === true,
      monthly_checks: count(body.pro?.monthly_checks, FALLBACK_PLANS.pro.monthly_checks),
      price: price && typeof price.unit_amount === "number" && typeof price.currency === "string" && typeof price.interval === "string"
        ? { unit_amount: price.unit_amount, currency: price.currency, interval: price.interval }
        : null,
    },
  };
}
