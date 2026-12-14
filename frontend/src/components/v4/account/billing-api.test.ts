import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "next/server") return next("next/server.js", context);
    if (specifier === "@/lib/session") return next("data:text/javascript,export async function getSessionToken(){return 'fixture'}", context);
    if (specifier.startsWith("@/lib/")) return next(new URL("../../../lib/" + specifier.slice(6) + ".ts", import.meta.url).href, context);
    return next(specifier, context);
  },
});
const { getBilling, billingLink } = await import("./api.ts");
const usage = await import("../../../app/api/auth/me/usage/route.ts");
hooks.deregister();

test("billing status, checkout and portal all require the account shown on the page", async t => {
  const calls: { path: string; init: RequestInit }[] = [];
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    calls.push({ path, init });
    if (path.endsWith("/billing")) return Response.json({ plan: "trial" });
    return Response.json({ url: "https://checkout.stripe.com/example" });
  });
  assert.equal((await getBilling(42)).plan, "trial");
  assert.equal((await billingLink("checkout", 42)).kind, "redirect");
  assert.equal((await billingLink("portal", 42)).kind, "redirect");
  assert.deepEqual(calls.map(c => c.path), ["/api/proxy/billing", "/api/proxy/billing/checkout", "/api/proxy/billing/portal"]);
  for (const { path, init } of calls) {
    assert.equal(new Headers(init.headers).get("X-ScaleCAD-Account-ID"), "42");
    if (path.endsWith("/billing")) continue;
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(String(init.body)), { return_to: "app" });
  }
  await assert.rejects(async () => getBilling(0));
  assert.notEqual((await billingLink("checkout", Number.NaN)).kind, "redirect");
  assert.equal(calls.length, 3);
});

test("a switched account cannot reach checkout or the portal, even with a URL in the error", async t => {
  let response: Response;
  const send = t.mock.method(globalThis, "fetch", async () => response);
  for (const kind of ["checkout", "portal"] as const) {
    for (const problem of [{ code: "workspace_changed" }, { detail: { code: "workspace_changed" } }]) {
      response = Response.json({ ...problem, url: "https://billing.stripe.com/example" }, { status: 409 });
      const result = await billingLink(kind, 42);
      assert.equal(result.kind, "changed");
      assert.match(result.message, /reload/i);
    }
  }
  assert.equal(send.mock.callCount(), 4);
});

test("usage verifies the displayed account and relays the server’s refusal", async t => {
  let seen: Headers | undefined;
  t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
    seen = new Headers(init.headers);
    return Response.json({ code: "workspace_changed" }, { status: 409, headers: { "X-ScaleCAD-Workspace-Changed": "1" } });
  });
  const result = await usage.GET(new Request("https://app.example/api/auth/me/usage", {
    headers: { "X-ScaleCAD-Account-ID": "42", "X-Other": "ignored" },
  }));
  assert.equal(seen?.get("x-scalecad-account-id"), "42");
  assert.equal(seen?.has("x-other"), false);
  assert.equal(result.status, 409);
  assert.equal(result.headers.get("x-scalecad-workspace-changed"), "1");
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.deepEqual(await result.json(), { code: "workspace_changed" });
});
