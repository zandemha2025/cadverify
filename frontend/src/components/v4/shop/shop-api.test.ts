// Rates and Actual costs read their saved records in ONE request per screen load.
// They used to read up to 16 records one by one, against a 60/hour per-route
// limit, so browsing between the two screens hit it within minutes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { browserWorkspace } from "../../../lib/workspace-binding.ts";

const hooks = registerHooks({ resolve(name, ctx, next) {
  if (name.startsWith("@/lib/")) return next(new URL(`../../../${name.slice(2)}.ts`, import.meta.url).href, ctx);
  return next(name, ctx);
} });
const api = await import("./shop-api.ts");
hooks.deregister();

test("the screens' records come from one latest-per-part request bound to the signed-in workspace", async t => {
  const calls: string[] = [];
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) => {
    calls.push(url);
    return new Response(JSON.stringify({ parts: [{ id: "a" }], total_parts: 1, has_more: false, details: [{ id: "a", result: null }] }), { status: 200 });
  });
  await assert.rejects(api.approveChange(1), { status: 409 });
  assert.equal(calls.length, 0);
  assert(browserWorkspace.bind(6, "a"));
  const body = await api.getLatestPerPart(12);
  assert.deepEqual(calls, ["/api/proxy/cost-decisions/latest-per-part?detail_limit=12"]);
  assert.equal(body.parts.length, 1);
  assert.equal(body.details.length, 1);
  const headers = new Headers(fetch.mock.calls[0].arguments[1]?.headers);
  assert.equal(headers.get("x-scalecad-account-id"), "6");
  assert.equal(headers.get("x-scalecad-workspace-id"), "a");
  Object.defineProperty(globalThis, "window", { configurable: true, value: new EventTarget() });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  fetch.mock.mockImplementationOnce(async () => new Response(null, { status: 409, headers: { "x-scalecad-workspace-changed": "1" } }));
  await assert.rejects(api.approveChange(1), { status: 409 });
  const approval = fetch.mock.calls[1].arguments[1]!;
  assert.equal(approval.method, "POST");
  assert.equal(new Headers(approval.headers).get("x-scalecad-workspace-id"), "a");
  await assert.rejects(api.discardRateDraft(9), { status: 409 });
  assert.equal(calls.length, 1);
  assert.equal(fetch.mock.callCount(), 2);
});

test("Rates, Actual costs, Changes and Machines make no per-record reads on load", () => {
  for (const name of ["rates-screen.tsx", "actuals-screen.tsx", "changes-screen.tsx", "machines-screen.tsx"]) {
    const src = readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
    assert.match(src, /usePartRecords\((12|6)\)/, name);
    assert.doesNotMatch(src, /recordDetail\(|getRecord\(|useRecords\(|listRecords\(/, name);
  }
});
