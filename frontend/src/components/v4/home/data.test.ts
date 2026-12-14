import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { browserWorkspace } from "../../../lib/workspace-binding.ts";

const hooks = registerHooks({ resolve(name, ctx, next) {
  if (name.startsWith("@/lib/")) return next(new URL(`../../../${name.slice(2)}.ts`, import.meta.url).href, ctx);
  if (name === "./model") return next("./model.ts", ctx);
  return next(name, ctx);
} });
const { records, machines } = await import("./data.ts");
hooks.deregister();

test("Home shares one current read but never returns its previous records after an account change", async t => {
  Object.defineProperty(globalThis, "window", { configurable: true, value: new EventTarget() });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ cost_decisions: [{ id: "one" }] }));
  assert(browserWorkspace.bind(3, "first"));
  assert.equal((await records()).cost_decisions[0].id, "one");
  assert.equal((await records()).cost_decisions[0].id, "one");
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(new Headers(fetch.mock.calls[0].arguments[1]?.headers).get("x-scalecad-workspace-id"), "first");
  fetch.mock.mockImplementationOnce(async () => new Response(null, { status: 409, headers: { "x-scalecad-workspace-changed": "1" } }));
  await assert.rejects(machines(), { status: 409 });
  await assert.rejects(records(), { status: 409 });
  assert.equal(fetch.mock.callCount(), 2);
});
