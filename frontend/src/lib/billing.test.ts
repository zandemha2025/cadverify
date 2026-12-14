import { test } from "node:test";
import assert from "node:assert/strict";

import { UI_V4 } from "./ui-v4-flag.ts";
import { billingStatus, formatProPrice, publicProPrice, isStripeUrl, parsePlans, FALLBACK_PLANS, requestCheckout, requestPortal, resetBillingStatusCache, PRO_SIGN_IN_HREF } from "./billing.ts";

function fake(status: number, body: unknown, calls: Array<{ url: string; init?: RequestInit }> = []) {
  return (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
}

test("checkout follows only Stripe-hosted URLs", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const ok = await requestCheckout(42, fake(200, { url: "https://checkout.stripe.com/c/pay/cs_1" }, calls));
  assert.deepEqual(ok, { kind: "redirect", url: "https://checkout.stripe.com/c/pay/cs_1" });
  assert.equal(calls[0].url, "/api/proxy/billing/checkout");
  assert.equal(calls[0].init?.method, "POST");
  assert.equal(new Headers(calls[0].init?.headers).get("x-scalecad-account-id"), "42");
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { return_to: UI_V4 ? "app" : "verify" });
  const hijacked = await requestCheckout(42, fake(200, { url: "https://evil.example/pay" }));
  assert.equal(hijacked.kind, "error");
  assert.equal(isStripeUrl("http://checkout.stripe.com/x"), false);
  assert.equal(isStripeUrl("https://billing.stripe.com/p/session/x"), true);
});

test("checkout routes signed-out, already-Pro and unavailable states", async () => {
  assert.deepEqual(await requestCheckout(42, fake(401, {})), { kind: "sign_in", href: PRO_SIGN_IN_HREF });
  assert.deepEqual(await requestCheckout(42, fake(409, { detail: { code: "already_pro", message: "x" } })), { kind: "manage" });
  assert.equal(PRO_SIGN_IN_HREF, UI_V4 ? "/login?next=%2Fapp%2Faccount%2Fbilling" : "/login?next=%2Fhistory");
  const off = await requestCheckout(42, fake(503, { detail: { code: "billing_unavailable", message: "Online checkout isn't available right now. Email us and we'll set up Pro for you." } }));
  assert.deepEqual(off, { kind: "error", message: "Online checkout isn't available right now. Email us and we'll set up Pro for you." });
  const offline = await requestCheckout(42, (async () => { throw new TypeError("offline"); }) as unknown as typeof fetch);
  assert.equal(offline.kind, "error");
});

test("portal opens Stripe's billing page", async () => {
  assert.deepEqual(await requestPortal(42, fake(200, { url: "https://billing.stripe.com/p/session/x" })), { kind: "redirect", url: "https://billing.stripe.com/p/session/x" });
  assert.equal((await requestPortal(42, fake(404, { detail: { message: "There's no billing on this account yet." } }))).kind, "error");
});

test("billing status is read once per displayed account", async () => {
  resetBillingStatusCache();
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetcher = fake(200, { checkout_available: true }, calls);
  await billingStatus(42, fetcher);
  await billingStatus(42, fetcher);
  assert.equal(calls.length, 1);
  await billingStatus(73, fetcher);
  assert.deepEqual(calls.map(c => new Headers(c.init?.headers).get("X-ScaleCAD-Account-ID")), ["42", "73"]);
  resetBillingStatusCache();
  assert.equal(await billingStatus(42, fake(401, {})), null);
});

test("legacy billing controls stop when the active account changes", async () => {
  resetBillingStatusCache();
  assert.equal(await billingStatus(42, fake(409, { code: "workspace_changed" })), "changed");
  for (const action of [requestCheckout, requestPortal]) {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const result = await action(42, fake(409, { code: "workspace_changed", url: "https://billing.stripe.com/example" }, calls));
    assert.equal(result.kind, "changed");
    assert.equal(calls.length, 1);
    assert.equal(new Headers(calls[0].init?.headers).get("x-scalecad-account-id"), "42");
    assert.deepEqual(await action(42, fake(401, {})), { kind: "sign_in", href: PRO_SIGN_IN_HREF });
    await action(0, fake(200, {}, calls));
    assert.equal(calls.length, 1);
  }
});

test("Pro price reads like a price tag", () => {
  assert.equal(formatProPrice({ unit_amount: 14900, currency: "usd", interval: "month" }), "$149/mo");
  assert.equal(formatProPrice({ unit_amount: 14950, currency: "usd", interval: "month" }), "$149.50/mo");
  assert.equal(formatProPrice({ unit_amount: 149000, currency: "usd", interval: "year" }), "$1,490/yr");
  assert.equal(formatProPrice(null), null);
});

test("plan facts fall back to documented defaults when the API is partial", () => {
  assert.deepEqual(parsePlans({ free: { work_checks: 20, catalog_parts: 40 }, pro: { checkout_available: true, monthly_checks: 60, price: { unit_amount: 14900, currency: "usd", interval: "month" } } }), {
    free: { work_checks: 20, personal_checks: 3, catalog_parts: 40 },
    pro: { checkout_available: true, monthly_checks: 60, price: { unit_amount: 14900, currency: "usd", interval: "month" } },
  });
  assert.deepEqual(parsePlans(null), FALLBACK_PLANS);
  assert.equal(parsePlans({ pro: { checkout_available: "yes", price: { unit_amount: "149" } } }).pro.checkout_available, false);
});

test("home and pricing use a real checkout interval or switch to inquiry", () => {
  const offer = { checkout_available: true, monthly_checks: 60, price: { unit_amount: 14900, currency: "usd", interval: "month" } };
  assert.equal(publicProPrice(offer), "$149/mo");
  assert.equal(publicProPrice({ ...offer, price: { ...offer.price, interval: "year" } }), "$149/yr");
  assert.equal(publicProPrice(FALLBACK_PLANS.pro), null);
  assert.equal(publicProPrice({ ...offer, checkout_available: false }), null);
  for (const invalid of [{ currency: "eur" }, { interval: "unknown" }, { unit_amount: -10 }, { unit_amount: 1.34 }]) {
    assert.equal(publicProPrice({ ...offer, price: { ...offer.price, ...invalid } }), null);
  }
});
