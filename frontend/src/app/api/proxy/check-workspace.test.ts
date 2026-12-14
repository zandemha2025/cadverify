import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { ACCOUNT_HEADER, WORKSPACE_HEADER } from "../../../lib/workspace-binding.ts";

const session = "data:text/javascript,export async function getSessionToken(){return 'synthetic-session'}";
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === "next/server") return next("next/server.js", context);
    if (name === "@/lib/session") return next(session, context);
    if (name.startsWith("@/lib/")) return next(new URL("../../../" + name.slice(2) + ".ts", import.meta.url).href, context);
    return next(name, context);
  },
});
const { POST } = await import("./[...path]/route.ts");
hooks.deregister();

const checks: [string, Record<string, string>][] = [
  ["validate", { "x-part-check-id": "single" }],
  ["validate/cost", { "x-part-check-id": "price" }],
  ["validate/preview-mesh", { "x-part-check-id": "preview" }],
  ["validate/assembly", { "x-part-check-id": "probe" }],
  ["validate/fit", {}],
  ["validate/repair", {}],
  ["rfq-packages", {}],
  ["uploads/multipart", { "idempotency-key": "part-retry" }],
  ["uploads/from-link", {}],
  ["catalog-runs", {}],
  ["catalog-runs/parts-list", {}],
  ["manifest/import", {}],
  ["identity/library/onboard", {}],
];

function submit(path: string, headers: Record<string, string>, read = () => {}) {
  const nextUrl = new URL("https://app.invalid/api/proxy/" + path);
  const request = new Request(nextUrl, { method: "POST", headers });
  Object.defineProperties(request, {
    nextUrl: { value: nextUrl },
    body: { get() { read(); return null; } },
  });
  return POST(request as Parameters<typeof POST>[0], { params: Promise.resolve({ path: path.split("/") }) });
}

test("a tab from before workspace checks cannot start a part or catalog upload under a new session", async t => {
  const backend = t.mock.method(global, "fetch", async () => Response.json({}));
  let reads = 0;
  for (const [path, markers] of checks) {
    for (const partial of [{}, { [ACCOUNT_HEADER]: "7" }, { [WORKSPACE_HEADER]: "A" },
      { [ACCOUNT_HEADER]: "7", [WORKSPACE_HEADER]: " " }]) {
      const response = await submit(path, { ...markers, ...partial }, () => { reads++; });
      assert.equal(response.status, 409, path);
      assert.equal(response.headers.get("x-scalecad-workspace-changed"), "1");
      assert.equal(response.headers.get("cache-control"), "no-store");
      const { detail } = await response.json();
      assert.equal(detail.code, "workspace_changed");
      assert.match(detail.message, /reload/i);
    }
  }
  assert.equal(reads, 0);
  assert.equal(backend.mock.callCount(), 0);
});

test("the backend still checks the account and workspace of a current tab", async t => {
  const backend = t.mock.method(global, "fetch", async (_url: string, init: RequestInit) => {
    const sent = new Headers(init.headers);
    assert.equal(sent.get(ACCOUNT_HEADER), "7");
    assert.equal(sent.get(WORKSPACE_HEADER), "A");
    return Response.json({}, { status: 409, headers: { "x-scalecad-workspace-changed": "1" } });
  });
  for (const [path, markers] of checks) {
    const response = await submit(path, { ...markers, [ACCOUNT_HEADER]: "7", [WORKSPACE_HEADER]: "A" });
    assert.equal(response.status, 409);
    assert.equal(response.headers.get("x-scalecad-workspace-changed"), "1");
  }
  assert.equal(backend.mock.callCount(), checks.length);
});

test("classic batch upload and other proxy callers retain their own contracts", async t => {
  const backend = t.mock.method(global, "fetch", async () => Response.json({}));
  for (const path of ["uploads/multipart", "validate/cost", "reconstruct", "orgs"]) {
    const response = await submit(path, { "idempotency-key": "browser-attempt" });
    assert.equal(response.status, 200);
  }
  assert.equal(backend.mock.callCount(), 4);
});
