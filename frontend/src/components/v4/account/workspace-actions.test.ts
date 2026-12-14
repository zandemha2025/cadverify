import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { browserWorkspace, WORKSPACE_CHANGED } from "../../../lib/workspace-binding.ts";
import { inWorkspace } from "./action-workspace.ts";

const owner = { userId: 42, orgId: "plant-a" };
const target = "plant-b";
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "next/cache") return next("data:text/javascript,export function revalidatePath(){}", context);
    if (specifier === "@/lib/session") return next("data:text/javascript,export async function getSessionToken(){return 'fixture'}", context);
    if (specifier === "@/lib/dal") return next("data:text/javascript,export function getSessionOrganizationAccess(){}", context);
    if (specifier === "@/lib/public-api") return next("data:text/javascript,export function publicApiOrigin(){}", context);
    if (specifier.startsWith("@/lib/")) return next(new URL("../../../lib/" + specifier.slice(6) + ".ts", import.meta.url).href, context);
    if (specifier === "@/components/v4/account/action-workspace") return next(new URL("./action-workspace.ts", import.meta.url).href, context);
    if (specifier === "./key-mint") return next("./key-mint.ts", context);
    return next(specifier, context);
  },
});
const settings = await import("../../../app/(app)/settings/organization/actions.ts");
const { mintKey } = await import("./actions.ts");
hooks.deregister();

test("settings changes use the displayed organization even when switching to a different one", async t => {
  const requests: Array<{ path: string; headers: Headers; body: unknown }> = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    requests.push({ path: new URL(url).pathname, headers: new Headers(init.headers), body: init.body ? JSON.parse(String(init.body)) : null });
    return Response.json({ org_id: target, emailed: false });
  });
  assert((await settings.switchOrganization(target, owner)).ok);
  assert((await settings.createInvite("test@example.test", "member", owner)).ok);
  assert((await settings.revokeInvite(7, owner)).ok);
  assert((await settings.removeMember(29, owner)).ok);
  assert((await settings.createSamlMapping("groups", "review", "viewer", owner)).ok);
  assert((await settings.deleteSamlMapping(9, owner)).ok);
  assert.deepEqual(requests.map(r => r.path), [
    "/api/v1/orgs/switch", "/api/v1/orgs/invites", "/api/v1/orgs/invites/7", "/api/v1/orgs/members/29",
    "/api/v1/orgs/saml/group-mappings", "/api/v1/orgs/saml/group-mappings/9",
  ]);
  for (const { headers } of requests) {
    assert.equal(headers.get("x-scalecad-account-id"), "42");
    assert.equal(headers.get("x-scalecad-workspace-id"), "plant-a");
    assert(headers.has("cookie"));
  }
  assert.deepEqual(requests[0].body, { org_id: "plant-b" });
  assert.deepEqual(requests[1].body, { email: "test@example.test", role: "member" });
  assert((await settings.removeMember(29)).ok);
  assert.equal(requests.at(-1)?.headers.has("x-scalecad-account-id"), false);
  assert.equal(requests.at(-1)?.headers.has("x-scalecad-workspace-id"), false);
});

test("bad workspace hints stop before any backend call", async t => {
  const send = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  for (const expected of [{ ...owner, userId: 0 }, { ...owner, orgId: " " }, { ...owner, orgId: "plant-a\n" }]) {
    const result = await settings.removeMember(29, expected);
    assert(!result.ok && result.workspaceChanged);
    const key = await mintKey({ kind: "rotate", id: 3 }, expected);
    assert(!key.ok && key.workspaceChanged);
  }
  assert.equal(send.mock.callCount(), 0);
});

test("a workspace conflict cannot be mistaken for a successful invitation, mapping or key", async t => {
  const calls: Headers[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    calls.push(new Headers(init.headers));
    return Response.json({ code: "workspace_changed" }, { status: 409, headers: { "X-ScaleCAD-Workspace-Changed": "1" } });
  });
  for (const result of [
    await settings.createInvite("test@example.test", "member", owner),
    await settings.deleteSamlMapping(9, owner),
    await mintKey({ kind: "create", name: "fixture", scope: "read", expiresInDays: 30 }, owner),
    await mintKey({ kind: "rotate", id: 7 }, owner),
  ]) {
    assert(!result.ok && result.workspaceChanged);
    assert.doesNotMatch(JSON.stringify(result), /fixture|session/);
  }
  assert.equal(calls.length, 4);
  for (const headers of calls) {
    assert.equal(headers.get("x-scalecad-account-id"), "42");
    assert.equal(headers.get("x-scalecad-workspace-id"), "plant-a");
  }
});

test("the tab blocks a stale action and discards a late success from the old workspace", async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  const events = new EventTarget();
  let changes = 0;
  events.addEventListener(WORKSPACE_CHANGED, () => { changes++; });
  Object.defineProperty(globalThis, "window", { value: events, configurable: true });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const submit = t.mock.fn(async () => ({ ok: true as const }));
  assert(!(await inWorkspace(submit)).ok);
  assert.equal(submit.mock.callCount(), 0);
  assert(browserWorkspace.bind(owner.userId, owner.orgId));
  const pending = Promise.withResolvers<{ ok: true; data: string }>();
  const old = inWorkspace(expected => {
    assert.deepEqual(expected, owner);
    return pending.promise;
  });
  t.mock.method(globalThis, "fetch", async () => Response.json({ code: "workspace_changed" }, {
    status: 409, headers: { "X-ScaleCAD-Workspace-Changed": "1" },
  }));
  const conflict = await inWorkspace(expected => settings.removeMember(29, expected));
  assert(!conflict.ok && conflict.workspaceChanged);
  assert.equal(changes, 1);
  pending.resolve({ ok: true, data: "must not be displayed" });
  const result = await old;
  assert(!result.ok && !("data" in result));
  assert(!(await inWorkspace(submit)).ok);
  assert.equal(submit.mock.callCount(), 0);
});
