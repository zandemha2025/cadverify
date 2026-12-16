import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { browserWorkspace } from "../../../lib/workspace-binding.ts";
import { homeMode } from "../onboard/first-run.ts";
import { invalidateSavedParts, onSavedPartsChanged } from "./cache.ts";

const hooks = registerHooks({ resolve(name, ctx, next) {
  if (name.startsWith("@/lib/")) return next(new URL(`../../../${name.slice(2)}.ts`, import.meta.url).href, ctx);
  if (name === "./model") return next("./model.ts", ctx);
  return next(name, ctx);
} });
const { records, machines, catalogPage, catalogTotal, makeRollup, portfolio, forget } = await import("./data.ts");
hooks.deregister();

test("a saved check refreshes Home whether open or revisited within the cache lifetime", async t => {
  assert(browserWorkspace.bind(3, "first"));
  t.after(() => forget(""));
  let count = 0;
  const reads = new Map<string, number>();
  t.mock.method(globalThis, "fetch", async (path: string) => {
    const route = path.split("?")[0];
    reads.set(route, (reads.get(route) ?? 0) + 1);
    switch (route) {
      case "/api/proxy/cost-decisions": return Response.json({ cost_decisions: Array(count).fill({ id: "check" }) });
      case "/api/proxy/catalog": return Response.json({ facets: { state: { checked: count } } });
      case "/api/proxy/catalog/makeability": return Response.json({ summary: {} });
      case "/api/proxy/catalog/portfolio": return Response.json({ summary: { parts: count } });
      case "/api/proxy/machine-inventory": return Response.json({ machines: [] });
      default: throw new Error("Unexpected route");
    }
  });
  async function home() {
    const [history, parts, summary] = await Promise.all([records(), catalogPage(1), portfolio(), makeRollup(), machines()]);
    const n = history.cost_decisions.length;
    assert.equal(catalogTotal(parts.facets), n);
    assert.equal(summary.summary.parts, n);
    return homeMode({ records: n, parts: n, dismissed: false });
  }
  assert.equal(await home(), "first");
  count = 1;
  invalidateSavedParts();
  assert.equal(await home(), "back");

  const refreshes: ReturnType<typeof home>[] = [];
  const leave = onSavedPartsChanged(() => refreshes.push(home()));
  t.after(leave);
  count = 4;
  invalidateSavedParts();
  assert.equal(await refreshes[0], "normal");
  assert.equal(await home(), "normal");
  leave();
  invalidateSavedParts();
  assert.equal(refreshes.length, 1);
  assert.equal(reads.get("/api/proxy/machine-inventory"), 1);
  assert.equal(reads.get("/api/proxy/cost-decisions"), 4);
  for (const path of ["catalog", "catalog/makeability", "catalog/portfolio"]) {
    assert.equal(reads.get("/api/proxy/" + path), 3, path);
  }
});

test("a late failure from before the save cannot evict the updated catalog", async t => {
  assert(browserWorkspace.bind(3, "first"));
  t.after(() => forget(""));
  const delayed = Promise.withResolvers<Response>();
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ rows: [{ part_key: "new" }] }));
  fetch.mock.mockImplementationOnce(() => delayed.promise);
  const old = catalogPage(1);
  invalidateSavedParts();
  const current = await catalogPage(1);
  delayed.resolve(new Response(null, { status: 503 }));
  await assert.rejects(old, { status: 503 });
  assert.equal(current.rows[0].part_key, "new");
  assert.equal(await catalogPage(1), current);
  assert.equal(fetch.mock.callCount(), 2);
});

test("Home rechecks price status on each visit and stops both fresh and cached reads after an account change", async t => {
  Object.defineProperty(globalThis, "window", { configurable: true, value: new EventTarget() });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  let stale = false;
  const fetch = t.mock.method(globalThis, "fetch", async (path: string, _init?: RequestInit) => {
    if (path.startsWith("/api/proxy/catalog?")) return Response.json({ rows: [{ part_key: "one" }] });
    return Response.json({ cost_decisions: [{ id: "one", is_stale: stale }] });
  });
  assert(browserWorkspace.bind(3, "first"));
  assert.equal((await records()).cost_decisions[0].is_stale, false);
  stale = true;
  assert.equal((await records()).cost_decisions[0].is_stale, true);
  assert.equal((await catalogPage(1)).rows[0].part_key, "one");
  assert.equal((await catalogPage(1)).rows[0].part_key, "one");
  assert.equal(fetch.mock.callCount(), 3);
  assert.equal(new Headers(fetch.mock.calls[0].arguments[1]?.headers).get("x-scalecad-workspace-id"), "first");
  fetch.mock.mockImplementationOnce(async () => new Response(null, { status: 409, headers: { "x-scalecad-workspace-changed": "1" } }));
  await assert.rejects(machines(), { status: 409 });
  await assert.rejects(records(), { status: 409 });
  await assert.rejects(catalogPage(1), { status: 409 });
  assert.equal(fetch.mock.callCount(), 4);
});
