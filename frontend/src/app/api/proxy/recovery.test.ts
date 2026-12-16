import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import * as uploads from "../../../lib/direct-upload-csp.ts";
import * as bodies from "../../../lib/proxy-request-body.ts";
import * as workspace from "../../../lib/workspace-binding.ts";

const ts = createRequire(import.meta.url)("typescript");
const source = ts.transpileModule(readFileSync(new URL("./[...path]/route.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const policy = "default-src 'none'; style-src 'nonce-0123456789abcdef0123456789abcdef'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
const recovery = "tenant-controls/recovery";

function relay(method: string, path: string, mime = "text/html; charset=utf-8", csp = policy) {
  const imports: Record<string, unknown> = {
    "@/lib/api-base": { backendUrl: (value: string) => value },
    "@/lib/session": { getSessionToken: () => "fixture" },
    "@/lib/proxy-request-body": bodies, "@/lib/direct-upload-csp": uploads,
    "@/lib/workspace-binding": workspace, "@/lib/e2e-fault-headers": { e2eFaultHeaders: () => ({}) },
  };
  const exports: Record<string, (...args: unknown[]) => Promise<Response>> = {};
  runInNewContext(source, {
    exports, require: (name: string) => imports[name], Response, Headers, process: { env: {} },
    fetch: async () => new Response("fixture", { headers: {
      "content-type": mime, "content-security-policy": csp, "cache-control": "private, no-store",
      "set-cookie": "other=fixture", "x-unrelated": "fixture",
    } }),
  });
  return exports[method](
    { method, nextUrl: { search: "?organization=one" }, headers: new Headers() },
    { params: Promise.resolve({ path: path.split("/") }) },
  );
}

test("the standalone recovery form and confirmation retain the backend style nonce and forbid script", async () => {
  for (const method of ["GET", "POST"]) {
    const response = await relay(method, recovery);
    assert.equal(response.headers.get("content-security-policy"), policy);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(response.headers.get("x-unrelated"), null);
    assert.equal(await response.text(), "fixture");
  }
});

test("the recovery exception does not relay a policy on other paths, methods or content types", async () => {
  for (const result of [
    relay("GET", recovery + "/export"), relay("GET", "other/recovery"),
    relay("GET", recovery, "application/json"), relay("PUT", recovery),
  ]) assert.equal((await result).headers.get("content-security-policy"), null);
});

test("an unexpected recovery policy cannot open up script access", async () => {
  const result = await relay("GET", recovery, "text/html", "default-src *");
  assert.equal(result.headers.get("content-security-policy"),
    "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
});
