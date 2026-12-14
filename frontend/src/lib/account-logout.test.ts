import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { browserWorkspace } from "./workspace-binding.ts";

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@/lib/api-base") return next(new URL("./api-base.ts", import.meta.url).href, context);
    if (specifier === "@/lib/workspace-binding") return next(new URL("./workspace-binding.ts", import.meta.url).href, context);
    return next(specifier, context);
  },
});
const { accountDeletionPreview, deleteAccount } = await import("../components/v4/datacontrol/api.ts");
hooks.deregister();

test("deletion preview and confirmation require the displayed account even before workspace lookup", async t => {
  const reached: string[] = [];
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    assert.equal(headers.get("x-scalecad-account-id"), "12");
    assert.equal(headers.get("x-scalecad-workspace-id"), reached.length > 1 ? "current" : null);
    reached.push(path);
    if (path.endsWith("/delete")) {
      assert.equal(init.method, "POST");
      assert.equal(headers.get("content-type"), "application/json");
      assert.deepEqual(JSON.parse(String(init.body)), { confirm_email: "person@example.test" });
    }
    return Response.json({ code: "workspace_changed", message: "Reload." }, { status: 409 });
  });
  for (let i = 0; i < 2; i++) {
    if (i) assert(browserWorkspace.bind(12, "current"));
    await assert.rejects(accountDeletionPreview(12), { status: 409, code: "workspace_changed" });
    await assert.rejects(deleteAccount("person@example.test", 12), { status: 409, code: "workspace_changed" });
  }
  await assert.rejects(accountDeletionPreview(0));
  await assert.rejects(deleteAccount("person@example.test", Number.NaN));
  assert.deepEqual(reached, Array(2).fill(["/api/proxy/account/deletion-preview", "/api/proxy/account/delete"]).flat());
});

test("logout is confirmed only by a positive receipt for the intended account", async t => {
  const { accountLogout } = await import("./account-logout.ts");
  let response: Response;
  const send = t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    assert.equal(path, "/api/auth/logout");
    assert.equal(init.method, "POST");
    assert.equal(new Headers(init.headers).get("x-scalecad-account-id"), "12");
    return response;
  });
  assert.ok(await accountLogout(undefined));
  assert.ok(await accountLogout(0));
  assert.equal(send.mock.callCount(), 0);
  for (const [status, code, message] of [
    [409, "session_conflict", "Two sign-ins."],
    [409, "workspace_changed", "Check your account."],
    [503, "logout_unconfirmed", "A session may still be active."],
  ] as const) {
    response = Response.json({ detail: { code, message } }, { status });
    assert.deepEqual(await accountLogout(12), { localOnly: false, message });
  }
  for (response of [
    Response.json({ ok: true }), Response.json({ ok: true, sessionsRevoked: false }),
    Response.json({ ok: true, sessionsRevoked: true }, { status: 202 }), new Response("invalid"),
  ]) {
    assert.equal((await accountLogout(12))?.localOnly, false);
  }
  const message = "This browser has no active sign-in.";
  response = Response.json({ ok: true, alreadySignedOut: true, sessionsRevoked: false, detail: { code: "already_signed_out", message } });
  assert.deepEqual(await accountLogout(12), { localOnly: true, message });
  response = Response.json({ ok: true, sessionsRevoked: true });
  assert.equal(await accountLogout(12), null);
  send.mock.mockImplementationOnce(() => { throw Error("offline"); });
  assert.ok(await accountLogout(12));
});
