import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { browserWorkspace, WORKSPACE_CHANGED } from "../../../lib/workspace-binding.ts";

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === "@/lib/api-base" || name === "@/lib/workspace-binding") {
      return next(new URL(`../../../${name.slice(2)}.ts`, import.meta.url).href, context);
    }
    return next(name, context);
  },
});
const api = await import("./api.ts");
hooks.deregister();

test("deletion cannot move to a different account or a workspace with the same part and name", async t => {
  const events = new EventTarget();
  Object.defineProperty(globalThis, "window", { configurable: true, value: events });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  let freezes = 0;
  events.addEventListener(WORKSPACE_CHANGED, () => freezes++);
  let account = "12", org = "first";
  const key = "a".repeat(64);
  const deleted: string[] = [];
  const calls: string[] = [];
  const send = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const h = new Headers(init.headers);
    const user = h.get("x-scalecad-account-id");
    const workspace = h.get("x-scalecad-workspace-id");
    calls.push(`${user}/${workspace}`);
    if ((user && user !== account) || (workspace && workspace !== org)) {
      return Response.json({ code: "workspace_changed", message: "Reopen Home." }, {
        status: 409, headers: { "x-scalecad-workspace-changed": "1" },
      });
    }
    if (init.method === "DELETE") deleted.push(`${org}:part`);
    if (url.endsWith("/orgs/current/delete")) {
      assert.equal(init.method, "POST");
      assert.deepEqual(JSON.parse(String(init.body)), { confirm_name: "Studio", keep_plan: true });
      deleted.push(`${org}:workspace`);
    }
    return Response.json({ ok: true });
  });
  const changed = { status: 409, code: "workspace_changed" };
  await assert.rejects(api.deletePart(key), changed);
  await assert.rejects(api.deleteOrg("Studio", true), changed);
  assert.equal(send.mock.callCount(), 0);
  assert(browserWorkspace.bind(12, "first"));
  await api.partDeletionPreview(key, true);
  await api.orgDeletionPreview();
  await api.deletePart(key, true);
  await api.deleteOrg("Studio", true);
  assert.deepEqual(deleted, ["first:part", "first:workspace"]);
  assert.deepEqual(calls, Array(4).fill("12/first"));
  assert.equal(send.mock.calls[2].arguments[0], `/api/proxy/parts/${key}?keep_fixed_copies=true`);
  await api.partDeletionPreview(key);
  await api.orgDeletionPreview();
  org = "second";
  await assert.rejects(api.deletePart(key), changed);
  account = "13";
  await assert.rejects(api.deleteOrg("Studio", true), changed);
  await assert.rejects(api.partDeletionPreview(key), changed);
  assert.equal(freezes, 1);
  assert.equal(send.mock.callCount(), 7);
  assert.deepEqual(deleted, ["first:part", "first:workspace"]);
});
