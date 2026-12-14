import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";

const zip = new File(["abc"], "parts.zip");
const manifest = new File(["filename\nabc"], "parts.csv");
const options = { requireWorkspace: true, manifest };
const orgs = "/api/proxy/orgs";
const batch = "/api/proxy/batch";
const uploads = "/api/proxy/uploads";
const active = (id = "A") => Response.json({
  upload_mode: "standard", account_can_write: true, active_org_id: id, organizations: [{ org_id: id, org_role: "admin", is_active: true }],
});
const created = () => Response.json({ batch_id: "run", status: "pending" });
const changed = () => new Response(null, { status: 409, headers: { "x-scalecad-workspace-changed": "1" } });
let sequence = 0;

// Isolate each tab. Use Node's SHA-256 in place of the browser WASM dependency.
async function tab(t: TestContext) {
  const entries = new Map<string, string>();
  const window = Object.assign(new EventTarget(), {
    location: { origin: "https://app.test" },
    localStorage: {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
      removeItem: (key: string) => entries.delete(key),
    },
  });
  Object.defineProperty(globalThis, "window", { configurable: true, value: window });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  const suffix = "?batch=" + sequence++;
  const binding = new URL("../workspace-binding.ts" + suffix, import.meta.url).href;
  const hooks = registerHooks({ resolve(name, context, next) {
    if (/workspace-binding(\.ts)?$/.test(name)) return next(binding, context);
    if (name === "@/lib/api-base") return next(new URL("../api-base.ts", import.meta.url).href, context);
    if (name === "hash-wasm") return next("data:text/javascript,import {createHash} from 'node:crypto';export function createSHA256(){return Object.assign(createHash('sha256'),{init(){}})}", context);
    if (/^\.\/part-upload(\.ts)?$/.test(name)) return next("./part-upload.ts" + suffix, context);
    if (/^\.{1,2}\/[^.]+$/.test(name)) return next(name + ".ts", context);
    return next(name, context);
  } });
  t.after(() => hooks.deregister());
  const { browserWorkspace } = await import(binding);
  const api: typeof import("./batch.ts") = await import("./batch.ts" + suffix);
  const integrations: typeof import("../integrations-api.ts") = await import("../integrations-api.ts" + suffix);
  const calls: { path: string; headers: Headers; body?: BodyInit | null }[] = [];
  let reply = (path: string): Response => path === orgs ? active() : path === batch ? created() : Response.json({ direct_upload: false });
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit = {}) => {
    calls.push({ path, headers: new Headers(init.headers), body: init.body });
    return reply(path);
  });
  return { ...api, ...integrations, calls, entries, browserWorkspace, bind: () => assert(browserWorkspace.bind(7, "A")),
    respond: (fn: typeof reply) => { reply = fn; } };
}

function assertBound(calls: { headers: Headers }[]) {
  assert(calls.length);
  for (const { headers } of calls) {
    assert.equal(headers.get("x-scalecad-account-id"), "7");
    assert.equal(headers.get("x-scalecad-workspace-id"), "A");
  }
}

test("v4 rejects unbound batches and CSVs while the legacy proxy still accepts its existing API", async t => {
  const a = await tab(t);
  await assert.rejects(a.createBatch(zip, options));
  await assert.rejects(a.createIntegrationRun({ connectorId: "csv", mode: "dry_run", file: manifest, requireWorkspace: true }));
  assert.equal(a.calls.length, 0);
  assert.equal((await a.createBatch(zip)).batch_id, "run");
  assert.deepEqual(a.calls.map(c => c.path), [uploads + "/capabilities", batch]);
  assert.equal((a.calls[1].body as FormData).get("file"), zip);
});

test("an explicitly proxied batch verifies membership before ZIP and manifest, while a mismatched account stops every retry", async t => {
  const a = await tab(t);
  a.bind();
  await a.createBatch(zip, options);
  assert.deepEqual(a.calls.map(c => c.path), [uploads + "/capabilities", orgs, batch]);
  assert.equal(a.calls[1].body, undefined);
  assert.equal((a.calls[2].body as FormData).get("file"), zip);
  assert.equal((a.calls[2].body as FormData).get("manifest"), manifest);
  a.respond(path => path === orgs ? changed() : Response.json({ direct_upload: false }));
  await assert.rejects(a.createBatch(zip, options));
  await assert.rejects(a.createBatch(zip, options));
  await assert.rejects(a.cancelBatch("run"));
  assert.deepEqual(a.calls.slice(3).map(c => c.path), [uploads + "/capabilities", orgs]);
  assertBound(a.calls);
});

test("direct ZIP uses the bound relay once, confirms the manifest separately and recovers a lost batch reply", async t => {
  const a = await tab(t);
  a.bind();
  let posts = 0;
  const plan = {
    upload_id: "U", direct_upload_id: "U", purpose: "batch_zip", filename: zip.name, size_bytes: zip.size,
    checksum_sha256: createHash("sha256").update("abc").digest("hex"), transport: "relay",
    part_size_bytes: 3, part_count: 1, status: "initiated", part_urls_complete: true,
    parts: [{ part_number: 1, url: "/api/v1/uploads/U/parts/1" }],
  };
  a.respond(path => {
    if (path === orgs) return active();
    if (path === uploads + "/capabilities") return Response.json({ direct_upload: true });
    if (path === uploads + "/multipart") return Response.json(posts ? { ...plan, status: "attached", idempotent_replay: true } : plan);
    if (path === uploads + "/U/parts") return Response.json({ ...plan, parts: [] });
    if (path === uploads + "/U/parts/1") return Response.json({ etag: "ok" });
    if (path === uploads + "/U/complete") return Response.json({ ...plan, status: "completed" });
    if (path === batch && ++posts === 1) throw new Error("reply lost");
    if (path === batch) return created();
    throw new Error("Unexpected route");
  });
  const stages: string[] = [];
  await assert.rejects(a.createBatch(zip, { ...options, onUploadProgress: p => stages.push(p.stage) }));
  assert.equal(posts, 1);
  assert.equal(a.entries.size, 1);
  assert.deepEqual(a.calls.map(c => c.path), [uploads + "/capabilities", orgs, uploads + "/multipart",
    uploads + "/U/parts", uploads + "/U/parts/1", uploads + "/U/complete", orgs, batch]);
  assert.equal(await (a.calls[4].body as Blob).text(), "abc");
  assert.equal(JSON.parse(String(a.calls[2].body)).purpose, "batch_zip");
  assert(stages.includes("uploading") && stages.includes("completing") && stages.includes("creating"));
  assert.equal((await a.createBatch(zip, options)).batch_id, "run");
  assert.deepEqual(a.calls.slice(8).map(c => c.path), [uploads + "/capabilities", orgs, uploads + "/multipart", orgs, batch]);
  const key = a.calls[2].headers.get("idempotency-key");
  assert(key);
  assert.equal(a.calls[10].headers.get("idempotency-key"), key);
  for (const c of a.calls.filter(c => c.path === batch)) {
    const form = c.body as FormData;
    assert.equal(form.get("direct_upload_id"), "U");
    assert.equal(form.get("manifest"), manifest);
    assert.equal(form.get("file"), null);
  }
  assertBound(a.calls);
  assert.equal(a.entries.size, 0);
});

test("an organization change between storage and the manifest prevents the batch POST", async t => {
  const a = await tab(t);
  a.bind();
  let checks = 0;
  a.respond(path => {
    if (path === orgs) return active(++checks === 1 ? "A" : "B");
    if (path === uploads + "/capabilities") return Response.json({ direct_upload: true });
    if (path === uploads + "/multipart") return Response.json({
      upload_id: "U", direct_upload_id: "U", purpose: "batch_zip", filename: zip.name, size_bytes: zip.size,
      checksum_sha256: createHash("sha256").update("abc").digest("hex"), status: "completed",
    });
    return created();
  });
  await assert.rejects(a.createBatch(zip, options), /manifest/i);
  assert.deepEqual(a.calls.map(c => c.path), [uploads + "/capabilities", orgs, uploads + "/multipart", orgs]);
  assert.equal(a.browserWorkspace.identity(), null);
});

test("only the explicit options conflict releases a stored batch for a deliberate new selection", async t => {
  const a = await tab(t);
  a.bind();
  let code = "temporarily_busy";
  a.respond(path => {
    if (path === orgs) return active();
    if (path === uploads + "/capabilities") return Response.json({ direct_upload: true });
    if (path === uploads + "/multipart") return Response.json({
      upload_id: "U", direct_upload_id: "U", purpose: "batch_zip", filename: zip.name, size_bytes: zip.size,
      checksum_sha256: createHash("sha256").update("abc").digest("hex"), status: "completed",
    });
    return Response.json({ code, message: "Check Batches for the original." }, { status: 409 });
  });
  await assert.rejects(a.createBatch(zip, options), { status: 409, code });
  assert.equal(a.entries.size, 1);
  code = "batch_options_changed";
  await assert.rejects(a.createBatch(zip, options), { status: 409, code, message: /check batches/i });
  assert.equal(a.entries.size, 0);
  assert.equal(a.calls.filter(c => c.path === batch).length, 2);
  assert.deepEqual(a.browserWorkspace.identity(), { userId: 7, orgId: "A" });
});

test("CSV preview and import each need membership and connector actions stop after a stale grant", async t => {
  const a = await tab(t);
  a.bind();
  const input = { connectorId: "csv", file: manifest, requireWorkspace: true };
  let checks = 0;
  a.respond(path => {
    if (path === orgs) return ++checks === 1 ? active() : changed();
    return Response.json({ run: { mode: "dry_run" }, profiles: [] });
  });
  await a.listConnectorCredentials("csv");
  assert.equal((await a.createIntegrationRun({ ...input, mode: "dry_run" })).mode, "dry_run");
  await assert.rejects(a.createIntegrationRun({ ...input, mode: "import" }));
  await assert.rejects(a.revokeConnectorCredential("profile"));
  await assert.rejects(a.runConnectorBom("profile", { part_id: "part", assembly_key: "key", mode: "import" }));
  assertBound(a.calls);
  assert.deepEqual(a.calls.slice(1).map(c => c.path), [orgs, "/api/proxy/integrations/runs", orgs]);
  assert.equal((a.calls[2].body as FormData).get("file"), manifest);
});
