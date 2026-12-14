import assert from "node:assert/strict";
import { disposable, expectStatus } from "./workspace-privacy.mjs";

const base = "http://localhost:3000";
const app = base + "/app";
const billing = app + "/account/billing";
const endpoint = base + "/api/proxy/billing";
const accountHeader = "x-scalecad-account-id";
const workspaceHeader = "x-scalecad-workspace-id";

export function billingConflict(kind, marked) {
  const problem = { code: "workspace_changed" };
  // A conflicting reply must never open a provider, even with a valid destination.
  const json = kind === "checkout"
    ? { ...problem, url: "https://checkout.stripe.com/fixture" }
    : { detail: problem, url: "https://billing.stripe.com/fixture" };
  return marked
    ? { status: 409, json, headers: { "x-scalecad-workspace-changed": "1", "cache-control": "no-store" } }
    : { status: 409, json };
}

// Exercise the real account check with reads only. The browser actions below
// use synthetic plan states and deliberately conflicting checkout responses.
export async function verifyBillingSwitch(page, { userId, orgId }, capture) {
  if (!disposable(process.env) || process.env.STRIPE_SECRET_KEY || process.env.STRIPE_API_BASE ||
      page.url() !== app || typeof capture !== "function") {
    throw new Error("Requires the isolated conversion job on its signed-in home page");
  }
  assert(Number.isSafeInteger(userId) && userId > 0 && typeof orgId === "string" && orgId, "Missing test workspace");
  const context = page.context();
  const lookup = id => context.request.get(endpoint, {
    headers: { [accountHeader]: String(id), [workspaceHeader]: orgId }, maxRedirects: 0,
  });
  const current = await lookup(userId);
  assert.equal(current.status(), 200);
  assert.equal((await current.json()).checkout_available, false);
  const stale = await lookup(userId === 1 ? 2 : userId - 1);
  assert.equal(stale.status(), 409);
  assert.equal(stale.headers()["x-scalecad-workspace-changed"], "1");
  const refusal = await stale.json();
  assert((refusal.detail ?? refusal).code === "workspace_changed");

  let action;
  let marked;
  let attempted = 0;
  let unexpected = 0;
  let providerRequests = 0;
  const responses = {};
  async function intercept(route) {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== base) {
      if (/(^|\.)stripe\.com$/.test(url.hostname)) providerRequests++;
      return route.abort();
    }
    const method = request.method();
    if (method === "POST" && url.href === base + "/api/auth/profile" && request.headers()[accountHeader] === String(userId)) {
      return route.fallback();
    }
    if (["GET", "HEAD"].includes(method) && (!url.pathname.startsWith("/api/") || !url.pathname.split("/").includes("billing"))) {
      return route.fallback();
    }
    const bound = request.headers()[accountHeader] === String(userId) && request.headers()[workspaceHeader] === orgId;
    if (method === "GET" && url.href === endpoint && bound) {
      const pro = action === "portal";
      return route.fulfill({ json: {
        plan: pro ? "pro" : "trial", status: pro ? "canceled" : null, current_period_end: null,
        checkout_available: true, manage_available: pro, pro_monthly_checks: 50,
      } });
    }
    if (method === "POST" && url.href === endpoint + "/" + action && bound && !attempted) {
      attempted++;
      return route.fulfill(billingConflict(action, marked));
    }
    unexpected++;
    return route.abort();
  }

  await context.route("**/*", intercept);
  try {
    for (const [kind, label, lock] of [
      ["checkout", "Upgrade to Pro", false],
      ["portal", "Manage billing", false],
      ["checkout", "Upgrade to Pro", true],
    ]) {
      action = kind;
      marked = lock;
      attempted = 0;
      const visit = await page.goto(billing);
      assert.equal(visit.status(), 200);
      assert(visit.headers()["x-proofshape-build"] === process.env.GITHUB_SHA);
      const main = page.getByRole("main", { name: "Plan and billing" });
      const pro = main.getByRole("region", { name: "Pro", exact: true });
      const button = pro.getByRole("button", { name: label, exact: true });
      if (kind === "checkout") {
        await pro.getByText(/Review the recurring price/).waitFor();
      } else {
        // The account still has real trial checks while the simulated subscription lapses.
        await main.getByRole("alert").filter({ hasText: "Review your subscription." }).waitFor();
        await main.getByRole("region", { name: "Free trial" }).getByText("Your plan", { exact: true }).waitFor();
        assert.equal(await main.getByRole("button", { name: "Upgrade to Pro" }).count(), 0);
      }
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url() === endpoint + "/" + kind && r.request().method() === "POST"),
        button.click(),
      ]);
      assert.equal(response.status(), 409);
      assert.equal(response.headers()["x-scalecad-workspace-changed"] === "1", marked);
      responses[marked ? "locked" : kind] = response.status();
      assert.deepEqual(response.request().postDataJSON(), { return_to: "app" });
      const screen = marked ? page.getByRole("main") : main;
      if (marked) {
        await screen.getByRole("heading", { name: "Your workspace changed", exact: true }).waitFor();
        assert.equal(await main.count(), 0);
        assert.match(await screen.innerText(), /Check the account and organization/);
      } else {
        const alert = main.getByRole("alert").filter({ hasText: "The signed-in account changed." });
        await alert.getByRole("button", { name: "Reload billing", exact: true }).waitFor();
      }
      assert.equal(await screen.getByRole("button", { name: /Upgrade to Pro|Manage billing/ }).count(), 0);
      assert(page.url() === billing);
      assert(!/@|privacy-|dash_session|bearer\s|password|token=|https?:\/\//i.test(await screen.innerText()));
      assert.equal(await screen.locator("input,textarea").count(), 0);
      await capture(marked ? "billing-workspace-changed" : "billing-" + kind + "-changed", screen);
      assert.equal(attempted, 1);
    }
    const [, membership] = await Promise.all([
      expectStatus(page.waitForResponse(r => r.url() === app && r.request().isNavigationRequest() && r.frame() === page.mainFrame())),
      expectStatus(page.waitForResponse(r => r.url() === base + "/api/proxy/orgs" && r.request().method() === "GET")),
      page.getByRole("button", { name: "Open Home", exact: true }).click(),
    ]);
    assert.equal(membership.request().headers()[accountHeader], String(userId));
    assert.equal((await membership.json()).active_org_id, orgId);
    await page.getByTestId("home-drop").waitFor();
    assert(page.url() === app);
    assert.equal(unexpected, 0);
    assert.equal(providerRequests, 0);
  } finally {
    await context.unroute("**/*", intercept);
  }
  return {
    staleBillingRead: stale.status(),
    simulatedCheckout: responses.checkout,
    simulatedPortal: responses.portal,
    simulatedWorkspaceChanged: responses.locked,
    providerRequests,
  };
}
