import assert from "node:assert/strict";

const base = "http://localhost:3000";
const app = base + "/app";
const billing = app + "/account/billing";
const endpoint = base + "/api/proxy/billing";
const accountHeader = "x-scalecad-account-id";

// Exercise the real account check with reads only. The browser actions below
// use synthetic plan states and deliberately conflicting checkout responses.
export async function verifyBillingSwitch(page, expectedUserId, capture) {
  const { disposable } = await import("./workspace-privacy.mjs");
  if (!disposable(process.env) || process.env.STRIPE_SECRET_KEY || process.env.STRIPE_API_BASE ||
      page.url() !== app || typeof capture !== "function") {
    throw new Error("Requires the isolated conversion job on its signed-in home page");
  }
  assert(Number.isSafeInteger(expectedUserId) && expectedUserId > 0, "Missing test account");
  const context = page.context();
  const lookup = id => context.request.get(endpoint, { headers: { [accountHeader]: String(id) }, maxRedirects: 0 });
  const current = await lookup(expectedUserId);
  assert.equal(current.status(), 200);
  assert.equal((await current.json()).checkout_available, false);
  const stale = await lookup(expectedUserId === 1 ? 2 : expectedUserId - 1);
  assert.equal(stale.status(), 409);
  assert.equal(stale.headers()["x-scalecad-workspace-changed"], "1");
  const refusal = await stale.json();
  assert((refusal.detail ?? refusal).code === "workspace_changed");

  let action;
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
    if (!url.pathname.startsWith("/api/") || !url.pathname.split("/").includes("billing")) {
      return route.fallback();
    }
    const method = request.method();
    const bound = request.headers()[accountHeader] === String(expectedUserId);
    if (method === "GET" && url.href === endpoint && bound) {
      const pro = action === "portal";
      return route.fulfill({ json: {
        plan: pro ? "pro" : "trial", status: pro ? "canceled" : null, current_period_end: null,
        checkout_available: true, manage_available: pro, pro_monthly_checks: 50,
      } });
    }
    if (method === "POST" && url.href === endpoint + "/" + action && bound && !attempted) {
      attempted++;
      const problem = { code: "workspace_changed" };
      // Even a response containing an otherwise valid destination must never redirect on a conflict.
      const json = action === "checkout"
        ? { ...problem, url: "https://checkout.stripe.com/fixture" }
        : { detail: problem, url: "https://billing.stripe.com/fixture" };
      return route.fulfill({ status: 409, json });
    }
    unexpected++;
    return route.abort();
  }

  await context.route("**/*", intercept);
  try {
    for (const [kind, label] of [["checkout", "Upgrade to Pro"], ["portal", "Manage billing"]]) {
      action = kind;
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
      responses[kind] = response.status();
      assert.deepEqual(response.request().postDataJSON(), { return_to: "app" });
      const alert = main.getByRole("alert").filter({ hasText: "The signed-in account changed." });
      await alert.getByRole("button", { name: "Reload billing", exact: true }).waitFor();
      assert.equal(await main.getByRole("button", { name: /Upgrade to Pro|Manage billing/ }).count(), 0);
      assert(page.url() === billing);
      assert(!/@|privacy-|dash_session|bearer\s|password|token=|https?:\/\//i.test(await main.innerText()));
      assert.equal(await main.locator("input,textarea").count(), 0);
      await capture("billing-" + kind + "-changed");
      assert.equal(attempted, 1);
      assert.equal(unexpected, 0);
      assert.equal(providerRequests, 0);
    }
    const home = await page.goto(app);
    assert.equal(home.status(), 200);
    assert(page.url() === app);
  } finally {
    await context.unroute("**/*", intercept);
  }
  return {
    staleBillingRead: stale.status(),
    simulatedCheckout: responses.checkout,
    simulatedPortal: responses.portal,
    providerRequests,
  };
}
