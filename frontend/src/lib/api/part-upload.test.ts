import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire, registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { test, type TestContext } from "node:test";

const app = "https://site.test", storage = "https://objects.test";
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const pick = (s = "abcd") => new File([s], "frame.stl", { lastModified: 123 });
const changed = () => Response.json({ code: "workspace_changed" }, { status: 409, headers: { "x-scalecad-workspace-changed": "1" } });
const hashModule = pathToFileURL(createRequire(import.meta.url).resolve("hash-wasm")).href;
let sequence = 0;

function browser(t: TestContext) {
  const entries = new Map<string, string>();
  const window = Object.assign(new EventTarget(), {
    location: { origin: app },
    localStorage: {
      get length() { return entries.size; },
      key: (i: number) => [...entries.keys()][i],
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
      removeItem: (key: string) => entries.delete(key),
    },
  });
  Object.defineProperty(globalThis, "window", { configurable: true, value: window });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  const calls: { path: string; init: RequestInit }[] = [];
  let respond: (path: string, init: RequestInit) => Response | Promise<Response> = () => changed();
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit = {}) => {
    calls.push({ path, init });
    return respond(path, init);
  });
  // A refresh gets a new tab binding and keeps only its localStorage.
  async function open(userId = 1, orgId = "A") {
    const suffix = "?tab=" + sequence++;
    const binding = new URL("../workspace-binding.ts" + suffix, import.meta.url).href;
    const hooks = registerHooks({
      resolve(name, context, next) {
        if (name === "../workspace-binding.ts") return next(binding, context);
        if (name === "hash-wasm") return next(hashModule, context);
        if (name === "@/lib/api-base") return next(new URL("../api-base.ts", import.meta.url).href, context);
        if (name === "./part-upload-plan") return next("./part-upload-plan.ts", context);
        return next(name, context);
      },
    });
    try {
      const { browserWorkspace } = await import(binding);
      if (userId) assert(browserWorkspace.bind(userId, orgId));
      const api: typeof import("./part-upload.ts") = await import("./part-upload.ts" + suffix);
      return { ...api, browserWorkspace };
    } finally {
      hooks.deregister();
    }
  }
  return { open, entries, calls, serve: (fn: typeof respond) => { respond = fn; } };
}

const membership = (org = "A") => Response.json({ upload_mode: "standard", account_can_write: true, active_org_id: org, organizations: [{ org_id: org, is_active: true, org_role: "member" }] });
function plan(id: string, text: string, status = "completed", transport = "relay") {
  const prefix = `/api/v1/uploads/${id}/parts/`;
  return {
    upload_id: id, direct_upload_id: id, purpose: "part", filename: "frame.stl", status, transport,
    size_bytes: text.length, checksum_sha256: digest(text), part_size_bytes: 2, part_count: text.length / 2,
    part_urls_complete: status === "initiated",
    parts: status === "initiated" ? Array.from({ length: text.length / 2 }, (_, i) => ({
      part_number: i + 1,
      url: transport === "relay" ? prefix + (i + 1)
        : `${storage}/incoming/A/${id}/part.stl?uploadId=unit&partNumber=${i + 1}&X-Amz-Signature=unit`,
    })) : [],
  };
}

test("matching metadata cannot reuse another CAD file, account, workspace or purpose", async t => {
  const local = browser(t);
  const keys: string[] = [];
  const ids = new Map<string, string>();
  const sums: string[] = [];
  local.serve((path, init) => {
    const headers = new Headers(init.headers);
    if (path.endsWith("/orgs")) return membership(headers.get("x-scalecad-workspace-id") ?? "A");
    assert(path.endsWith("/uploads/multipart"));
    const { checksum_sha256, filename, purpose } = JSON.parse(String(init.body));
    sums.push(checksum_sha256);
    const key = headers.get("idempotency-key")!;
    keys.push(key);
    if (!ids.has(key)) ids.set(key, "U" + ids.size);
    return Response.json({ ...plan(ids.get(key)!, "abcd"), checksum_sha256, filename, purpose });
  });
  const file = (text: string) => new File([text], "frame.zip", { lastModified: 123 });
  await (await local.open()).uploadPart(file("abcd"));
  const again = await local.open();
  assert.equal((await again.uploadPart(file("abcd"))).uploadId, "U0");
  const revised = await again.uploadPart(file("wxyz"));
  assert.equal(revised.sha256, digest("wxyz"));
  assert.equal(revised.uploadId, "U1");
  const other = await local.open(2);
  assert.deepEqual(other.pendingUploads(), []);
  await other.uploadPart(file("abcd"));
  await (await local.open(1, "B")).uploadPart(file("abcd"));
  await (await local.open()).uploadPart(file("abcd"), undefined, undefined, "batch_zip", { kind: "catalog" });
  assert.equal(keys[0], keys[1]);
  assert.equal(new Set(keys).size, 5);
  assert.equal(sums[2], digest("wxyz"));
});

test("an unbound or changed tab never submits the filename or the bytes", async t => {
  const local = browser(t);
  await assert.rejects((await local.open(0)).uploadPart(pick()));
  assert.deepEqual(local.calls, []);
  await assert.rejects((await local.open()).uploadPart(pick()));
  assert.deepEqual(local.calls.map(c => c.path), ["/api/proxy/orgs"]);
  assert.equal(local.entries.size, 0);
});

test("an old upload with no account binding stays private and is collected at expiry", async t => {
  const local = browser(t);
  const key = "scalecad.upload.v1:old";
  const old = { key, savedAt: Date.now(), uploadId: "U", idem: "part-" + crypto.randomUUID() };
  local.entries.set(key, JSON.stringify(old));
  const tab = await local.open();
  assert.deepEqual(tab.pendingUploads(), []);
  assert(local.entries.has(key));
  local.entries.set(key, JSON.stringify({ ...old, savedAt: 0 }));
  assert.deepEqual(tab.pendingUploads(), []);
  assert.equal(local.entries.size, 0);
});

function received(parts: unknown[] = []) {
  return Response.json({ direct_upload_id: "U", status: "initiated", part_size_bytes: 2, part_count: 2, parts });
}

test("lost access while listing received parts never falls back to sending the whole file", async t => {
  const local = browser(t);
  for (const refusal of [changed, () => Response.json({}, { status: 403 }), () => Response.json({}, { status: 503 })]) {
    const tab = await local.open();
    local.calls.length = 0;
    local.serve(path => {
      if (path.endsWith("/orgs")) return membership();
      if (path.endsWith("/multipart")) return Response.json(plan("U", "abcd", "initiated"));
      return refusal();
    });
    await assert.rejects(tab.uploadPart(pick()), { status: refusal().status });
    assert.deepEqual(local.calls.map(c => c.path), ["/api/proxy/orgs", "/api/proxy/uploads/multipart", "/api/proxy/uploads/U/parts"]);
  }
});

test("a refreshed relay upload sends only missing bytes and confirms the same upload", async t => {
  const local = browser(t);
  let interrupted = true;
  local.serve((path, init) => {
    if (path.endsWith("/orgs")) return membership();
    if (path.endsWith("/multipart")) return Response.json(plan("U", "abcd", "initiated"));
    if (path.endsWith("/parts")) return interrupted ? changed() : received([{ part_number: 1, etag: "one", size_bytes: 2 }]);
    if (path.endsWith("/complete")) return Response.json(plan("U", "abcd"));
    assert.equal(init.method, "PUT");
    return Response.json({ etag: "two" });
  });
  await assert.rejects((await local.open()).uploadPart(pick()), { status: 409 });
  interrupted = false;
  const tab = await local.open();
  assert.equal(tab.pendingUploads().length, 1);
  const done = await tab.uploadPart(pick());
  assert.equal(done.uploadId, "U");
  const chunks = local.calls.filter(c => c.init.method === "PUT");
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].path, "/api/proxy/uploads/U/parts/2");
  assert.equal(await (chunks[0].init.body as Blob).text(), "cd");
  assert.equal(chunks[0].init.redirect, "error");
  const started = local.calls.filter(c => c.path.endsWith("/multipart"));
  assert.equal(new Headers(started[0].init.headers).get("idempotency-key"), new Headers(started[1].init.headers).get("idempotency-key"));
  for (const { init } of local.calls) {
    assert.equal(new Headers(init.headers).get("x-scalecad-account-id"), "1");
    assert.equal(new Headers(init.headers).get("x-scalecad-workspace-id"), "A");
  }
  assert.deepEqual(JSON.parse(String(local.calls.at(-1)?.init.body)).parts, [{ part_number: 1, etag: "one" }, { part_number: 2, etag: "two" }]);
});

test("an inconsistent plan or receipt is refused before sending any bytes", async t => {
  const local = browser(t);
  for (const change of [
    { checksum_sha256: digest("wxyz") }, { filename: "wrong.stl" }, { purpose: "batch_zip" },
    { size_bytes: 12 }, { part_count: 3 }, { direct_upload_id: "other" }, { part_urls_complete: false },
    { parts: [{ part_number: 1, url: "/api/v1/uploads/U/parts/1" }, { part_number: 2, url: "/api/v1/uploads/V/parts/2" }] },
  ]) {
    const tab = await local.open();
    local.calls.length = 0;
    local.serve(path => path.endsWith("/orgs") ? membership() : Response.json({ ...plan("U", "abcd", "initiated"), ...change }));
    await assert.rejects(tab.uploadPart(pick()), { code: "UPLOAD_MISMATCH" });
    assert(!local.calls.some(c => c.init.method === "PUT" || c.path.endsWith("/complete")));
  }
});

test("S3 targets require the server's exact origin and correct object, with no session headers", async t => {
  const local = browser(t);
  for (const origin of [null, "https://other.test", storage]) {
    const tab = await local.open();
    local.calls.length = 0;
    local.serve((path, init) => {
      if (path.endsWith("/orgs")) return membership();
      if (path.endsWith("/multipart")) return Response.json(plan("U", "abcd", "initiated", "s3"), { headers: origin ? { "X-ScaleCAD-Upload-Origin": origin } : {} });
      if (path.endsWith("/parts")) return received();
      if (path.endsWith("/complete")) return Response.json(plan("U", "abcd"));
      assert.equal(init.method, "PUT");
      return new Response(null, { headers: { etag: "part" } });
    });
    if (origin === storage) assert.equal((await tab.uploadPart(pick())).uploadId, "U");
    else await assert.rejects(tab.uploadPart(pick()), { code: "UPLOAD_MISMATCH" });
    const puts = local.calls.filter(c => c.init.method === "PUT");
    assert.equal(puts.length, origin === storage ? 2 : 0);
    for (const { path, init } of puts) {
      assert.equal(new URL(path).origin, storage);
      assert.equal(init.credentials, "omit");
      assert.equal(init.redirect, "error");
      assert.deepEqual([...new Headers(init.headers)], []);
    }
  }
});

test("a marked workspace refusal stops concurrent transfers before another chunk or completion", async t => {
  const local = browser(t);
  const tab = await local.open();
  local.serve((path, init) => {
    if (path.endsWith("/orgs")) return membership();
    if (path.endsWith("/multipart")) return Response.json(plan("U", "abcdefgh", "initiated"));
    if (path.endsWith("/parts")) return Response.json({ direct_upload_id: "U", status: "initiated", part_size_bytes: 2, part_count: 4, parts: [] });
    if (path.endsWith("/parts/1")) return changed();
    return new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true }));
  });
  await assert.rejects(tab.uploadPart(pick("abcdefgh")), { status: 409, code: "workspace_changed" });
  const puts = local.calls.filter(c => c.init.method === "PUT");
  assert.equal(puts.length, 3);
  assert(puts.every(c => c.init.signal?.aborted));
  assert(!local.calls.some(c => c.path.endsWith("/parts/4") || c.path.endsWith("/complete")));
  assert.equal(tab.browserWorkspace.identity(), null);
});

test("expired S3 links are renewed only for the original object and provider upload", async t => {
  const local = browser(t);
  t.mock.method(globalThis, "setTimeout", (fn: () => void) => queueMicrotask(fn));
  for (const refresh of ["same", "origin", "provider", "prefix", "workspace"]) {
    const tab = await local.open();
    let puts = 0;
    const start = plan("U", "abcd", "initiated", "s3");
    local.serve((path, init) => {
      if (path.endsWith("/orgs")) return membership();
      if (path.endsWith("/multipart")) return Response.json(start, { headers: { "X-ScaleCAD-Upload-Origin": storage } });
      if (path.endsWith("/parts")) {
        if (!init.method) return received([{ part_number: 1, etag: "one", size_bytes: 2 }]);
        if (refresh === "workspace") return changed();
        let url = start.parts[1].url;
        if (refresh === "origin") url = url.replace(storage, "https://other.test");
        if (refresh === "prefix") url = url.replace("/incoming/", "/other/incoming/");
        if (refresh === "provider") url = url.replace("uploadId=unit", "uploadId=other");
        return Response.json({ direct_upload_id: "U", parts: [{ part_number: 2, url }] });
      }
      if (path.endsWith("/complete")) return Response.json(plan("U", "abcd"));
      return ++puts === 1 ? new Response(null, { status: 403 }) : new Response(null, { headers: { etag: "two" } });
    });
    if (refresh === "same") assert.equal((await tab.uploadPart(pick())).uploadId, "U");
    else await assert.rejects(tab.uploadPart(pick()), { code: refresh === "workspace" ? "workspace_changed" : "UPLOAD_MISMATCH" });
    assert.equal(puts, refresh === "same" ? 2 : 1);
  }
});

test("replaying an attached job requires the original receipt, not a new upload id", async t => {
  const local = browser(t);
  let res = plan("U", "abcd");
  local.serve(path => path.endsWith("/orgs") ? membership() : Response.json({ ...res, idempotent_replay: true }));
  const start = await local.open();
  const first = await start.uploadPart(pick());
  for (const status of ["attached", "consumed"]) {
    res = plan("U", "abcd", status);
    assert.deepEqual(await (await local.open()).uploadPart(pick()), first);
  }
  res = plan("V", "abcd", "attached");
  await assert.rejects((await local.open()).uploadPart(pick()), { code: "UPLOAD_MISMATCH" });
  assert(!local.calls.some(c => c.init.method === "PUT" || c.path.endsWith("/complete")));
});

test("a quota response cannot discard another active upload", async t => {
  const local = browser(t);
  local.serve(path => path.endsWith("/orgs") ? membership() : Response.json(plan("U", "abcd")));
  await (await local.open()).uploadPart(pick());
  const second = await local.open();
  local.serve(path => path.endsWith("/orgs") ? membership() : Response.json({ code: "DIRECT_UPLOAD_ADMISSION_LIMIT", message: "Finish an existing upload." }, { status: 429 }));
  await assert.rejects(second.uploadPart(pick("wxyz")), { status: 429 });
  assert(!local.calls.some(c => c.path.endsWith("/abort")));
  assert.deepEqual(second.pendingUploads().map(r => r.uploadId), ["U"]);
});

const zipFile = () => new File(["abcd"], "frame.zip", { type: "application/zip", lastModified: 1 });
const list = (content = "a,1") => new File([content], "parts.csv", { lastModified: 1 });
const batch = { kind: "batch", webhook: false, concurrencyLimit: 3, manifest: list() } as const;
const catalog = { kind: "catalog", quantity: 5, materialClass: "steel", manifest: list() } as const;

test("the same ZIP in Batches and Catalog has distinct jobs, both recover after a lost reply", async t => {
  const local = browser(t);
  const keys = new Map<string, string>();
  let status = "completed";
  local.serve((path, init) => {
    if (path.endsWith("/orgs")) return membership();
    const key = new Headers(init.headers).get("idempotency-key")!;
    const replay = keys.has(key);
    if (!replay) keys.set(key, "U" + keys.size);
    return Response.json({ ...plan(keys.get(key)!, "abcd", status), purpose: "batch_zip", filename: "frame.zip", idempotent_replay: replay });
  });
  for (const intent of [batch, catalog]) {
    status = "completed";
    const first = await (await local.open()).uploadPart(zipFile(), undefined, undefined, "batch_zip", intent);
    for (status of ["attached", "preparing", "prepared", "consumed"]) {
      const retry = await (await local.open()).uploadPart(zipFile(), undefined, undefined, "batch_zip", { ...intent, manifest: list() });
      assert.deepEqual(retry, first);
    }
  }
  assert.equal(keys.size, 2);
  assert(!local.calls.some(c => c.init.method === "PUT" || c.path.endsWith("/complete")));
});

test("a changed command, unverified webhook or failed batch never reports an attachment as recovered", async t => {
  const local = browser(t);
  for (const [first, second, status, replay] of [
    [batch, { ...batch, concurrencyLimit: 4 }, "attached", true],
    [batch, { ...batch, manifest: list("a,2") }, "attached", true],
    [{ ...batch, webhook: true }, { ...batch, webhook: true }, "attached", true],
    [catalog, { ...catalog, materialClass: "polymer" }, "preparing", true],
    [catalog, { ...catalog, quantity: 6 }, "prepared", true],
    [catalog, { ...catalog, manifest: null }, "consumed", true],
    [catalog, catalog, "failed", true],
    [batch, batch, "prepared", false],
  ] as const) {
    local.entries.clear();
    let retry = false;
    local.serve(path => path.endsWith("/orgs") ? membership() : Response.json({
      ...plan("U", "abcd", retry ? status : "completed"), purpose: "batch_zip", filename: "frame.zip", idempotent_replay: retry && replay,
    }));
    await (await local.open()).uploadPart(zipFile(), undefined, undefined, "batch_zip", first);
    retry = true;
    await assert.rejects((await local.open()).uploadPart(zipFile(), undefined, undefined, "batch_zip", second),
      { code: "BATCH_UPLOAD_UNCONFIRMED", retryable: false, message: /Batches|Catalog/i });
    assert(!JSON.stringify([...local.entries]).includes("parts.csv"));
  }
});
