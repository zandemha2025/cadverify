import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// The cookie view has one value per name, while the raw request can contain both scopes.
const requestStore = "data:text/javascript," + encodeURIComponent(`
  export const tab = { headers: new Headers(), deleted: [], set: [] };
  export async function headers() { return tab.headers; }
  export async function cookies() {
    const entries = (tab.headers.get("cookie") || "").split(";").map(field => field.trim().split("="));
    const values = new Map(entries);
    return {
      get(name) { return values.has(name) ? {value: values.get(name)} : undefined; },
      delete(name) { tab.deleted.push(name); },
      set(name) { tab.set.push(name); }
    };
  }
`);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "next/server") return next("next/server.js", context);
    if (specifier === "next/headers") return next(requestStore, context);
    if (specifier === "@/lib/auth-proxy") return next("data:text/javascript,export function signedAuthProxyHeaders(){ return {}; }", context);
    if (specifier.startsWith("@/lib/")) return next(new URL(specifier.slice(6) + ".ts", import.meta.url).href, context);
    return next(specifier, context);
  },
});
const { tab } = await import(requestStore);
const logout = await import("../app/api/auth/logout/route.ts");
const twoStep = await import("../app/api/auth/two-step/[action]/route.ts");
hooks.deregister();

function request(cookie: string, extra: Record<string, string> = {}) {
  tab.deleted = [];
  tab.set = [];
  tab.headers = new Headers({ cookie, ...extra });
  return new Request("https://app.example/api/auth", { method: "POST", headers: tab.headers });
}

test("logout refuses two different sign-ins before clearing either scope or contacting the backend", async t => {
  const backend = t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true }));
  for (const raw of [
    "dash_session=first; lang=en; dash_session=second",
    "dash_session=second; dash_session=first",
    "dash_session=; dash_session=second",
  ]) {
    const res = await logout.POST(request(raw));
    assert.equal(res.status, 409);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const body = await res.json();
    assert.equal(body.detail.code, "session_conflict");
    assert.match(body.detail.message, /clear site data/i);
    assert.doesNotMatch(body.detail.message, /first|second/);
    assert.equal(body.sessionsRevoked, undefined);
    assert.deepEqual(tab.deleted, []);
  }
  const refused = await logout.POST(request("dash_session=first; dash_session=second", { origin: "https://other.example" }));
  assert.equal(refused.status, 403);
  assert.deepEqual(tab.deleted, []);
  assert.equal(backend.mock.callCount(), 0);
});

test("one signed-in account is revoked only once, even if both scopes carry the same value", async t => {
  const requests: Headers[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(new URL(url).pathname, "/auth/logout-all");
    assert.equal(init.method, "POST");
    requests.push(new Headers(init.headers));
    return Response.json({ ok: true, session_version: 1 });
  });
  const res = await logout.POST(request("dash_session=same; prev_dash_session=other; dash_session=same", { "X-ScaleCAD-Account-ID": "12" }));
  assert.deepEqual(await res.json(), { ok: true, sessionsRevoked: true });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].get("cookie"), "dash_session=same");
  assert.equal(requests[0].get("X-ScaleCAD-Account-ID"), "12");
  assert.deepEqual(tab.deleted, ["dash_session"]);
});

test("an absent or unusable session signs out locally without claiming to revoke other sessions", async t => {
  let result: Response;
  const backend = t.mock.method(globalThis, "fetch", async () => result);
  async function localOnly(raw: string) {
    const res = await logout.POST(request(raw));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.alreadySignedOut, true);
    assert.equal(body.sessionsRevoked, false);
    assert.equal(body.detail.code, "already_signed_out");
    assert.match(body.detail.message, /other devices/);
  }
  await localOnly("lang=en");
  assert.equal(backend.mock.callCount(), 0);
  for (result of [
    Response.json({ code: "dashboard_auth_required" }, { status: 401 }),
    Response.json({ detail: { code: "session_revoked" } }, { status: 401 }),
    Response.json({ code: "account_deactivated" }, { status: 403 }),
  ]) {
    await localOnly("dash_session=ended");
    assert.deepEqual(tab.deleted, ["dash_session"]);
  }
  assert.equal(backend.mock.callCount(), 3);
});

test("an unrelated refusal or an incomplete success is no revocation receipt", async t => {
  let result: Response;
  t.mock.method(globalThis, "fetch", async () => result);
  for (result of [
    Response.json({}), Response.json({ ok: false }), new Response("unavailable"),
    Response.json({ ok: true }), Response.json({ ok: true, session_version: null }),
    Response.json({ ok: true, session_version: 0 }), Response.json({ ok: true, session_version: "1" }),
    new Response("", { status: 401 }), Response.json({ code: "unrelated" }, { status: 403 }),
  ]) {
    const res = await logout.POST(request("dash_session=single"));
    assert.equal(res.status, 503);
    assert.equal((await res.json()).detail.code, "logout_unconfirmed");
    assert.deepEqual(tab.deleted, ["dash_session"]);
  }
});

test("logout leaves a different account intact and never promises sign-out on service failure", async t => {
  let status = 409;
  t.mock.method(globalThis, "fetch", async () => {
    if (!status) throw new Error("offline");
    return Response.json({ code: "workspace_changed" }, { status });
  });
  const changed = await logout.POST(request("dash_session=second", { "X-ScaleCAD-Account-ID": "12" }));
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).detail.code, "workspace_changed");
  assert.deepEqual(tab.deleted, []);
  for (status of [503, 0]) {
    const res = await logout.POST(request("dash_session=single"));
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.detail.code, "logout_unconfirmed");
    assert.match(body.detail.message, /may still be active/);
    assert.equal(body.sessionsRevoked, undefined);
    assert.deepEqual(tab.deleted, ["dash_session"]);
  }
});

test("conflicting two-step cookies never select a challenge, forward a code, set a session or clear one scope", async t => {
  const backend = t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true }));
  const a = "cv_two_step=ts1.first-fixture";
  const b = "cv_two_step=ts1.other-fixture";
  for (const action of ["state", "verify", "setup", "setup-confirm"]) {
    for (const raw of [a + "; " + b, b + "; " + a, "cv_two_step=; " + a, a + "; dash_session=a; dash_session=b"]) {
      const res = await twoStep.POST(request(raw), { params: Promise.resolve({ action }) });
      assert.equal(res.status, 409);
      assert.equal(res.headers.get("cache-control"), "no-store");
      const body = await res.json();
      assert.equal(body.detail.code, "two_step_challenge_invalid");
      assert.match(body.detail.message, /clear site data/i);
      assert.doesNotMatch(body.detail.message, /ts1|fixture/);
      assert.deepEqual(tab.deleted, []);
      assert.deepEqual(tab.set, []);
    }
  }
  assert.equal(backend.mock.callCount(), 0);
  const same = await twoStep.POST(request(a + "; " + a), { params: Promise.resolve({ action: "state" }) });
  assert.equal(same.status, 200);
  assert.equal(backend.mock.callCount(), 1);
  const missing = await twoStep.POST(request("lang=en"), { params: Promise.resolve({ action: "state" }) });
  assert.equal(missing.status, 401);
  assert.equal(backend.mock.callCount(), 1);
});
