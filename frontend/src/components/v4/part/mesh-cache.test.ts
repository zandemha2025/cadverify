import { browserWorkspace } from "../../../lib/workspace-binding.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { forgetPreviews, loadStoredPreview, retireLegacyPreviews, type MeshResult } from "./mesh-cache.ts";

browserWorkspace.bind(7, "workshop");

const key = "a".repeat(64);
const allowed = () => Response.json({ mesh_hash: key, kept: true });
const fresh = (): MeshResult => ({
  mesh: { origin: "stored", blob: new Blob(["current preview"]), faceHash: "face", faceSpace: "analysis" },
  kept: true,
  error: null,
});

test("a legacy preview never opens for refused, missing, stale or unverified source status", async (t) => {
  let reads = 0;
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: {
    open() { reads++; throw new Error("legacy data"); },
  } });
  t.after(() => { Reflect.deleteProperty(globalThis, "indexedDB"); });
  const status = t.mock.method(globalThis, "fetch");
  const responses = [
    ...[401, 403, 404, 503].map(code => new Response(null, { status: code })),
    Response.json({ mesh_hash: key, kept: false }),
    Response.json({ mesh_hash: key, kept: "true" }),
    Response.json({ mesh_hash: "b".repeat(64), kept: true }),
    Response.json({ kept: true }),
    new Response("not JSON"),
    null,
  ];
  const build = t.mock.fn(async () => fresh());
  for (const response of responses) {
    status.mock.mockImplementation(async () => {
      if (!response) throw new Error("offline");
      return response;
    });
    const result = await loadStoredPreview(key, build);
    assert.equal(result.mesh, null);
    assert.notEqual(result.kept, true);
  }
  assert.equal(reads, 0);
  assert.equal(build.mock.callCount(), 0);
});

test("every saved view checks its workspace, coalesces concurrent builds, then drops the result", async (t) => {
  const status = t.mock.method(globalThis, "fetch", async () => allowed());
  const built = Promise.withResolvers<MeshResult>();
  const build = t.mock.fn(() => built.promise);
  const ready = Promise.withResolvers<void>();
  const first = loadStoredPreview(key, build);
  const second = loadStoredPreview(key, build, () => ready.resolve());
  await ready.promise;
  built.resolve(fresh());
  assert.equal(await (await first).mesh?.blob.text(), "current preview");
  assert.equal((await second).mesh?.origin, "stored");
  assert.equal(build.mock.callCount(), 1);
  const reopened = await loadStoredPreview(key, async () => fresh());
  assert.notEqual(reopened.mesh, (await first).mesh);
  assert.equal(status.mock.callCount(), 3);
  for (const { arguments: [url, options] } of status.mock.calls) {
    assert.equal(url, `/api/proxy/parts/${key}/source-status`);
    assert.equal(options?.cache, "no-store");
    const headers = new Headers(options?.headers);
    assert.equal(headers.get("X-ScaleCAD-Account-ID"), "7");
    assert.equal(headers.get("X-ScaleCAD-Workspace-ID"), "workshop");
  }
});

test("a refused refresh or deletion during a build discards late bytes and allows a later authorized view", async (t) => {
  const status = t.mock.method(globalThis, "fetch", async () => allowed());
  for (const action of ["deletion", "refusal"]) {
    const built = Promise.withResolvers<MeshResult>();
    const started = Promise.withResolvers<void>();
    const first = loadStoredPreview(key, () => { started.resolve(); return built.promise; });
    await started.promise;
    if (action === "deletion") forgetPreviews([key]);
    else {
      status.mock.mockImplementationOnce(async () => new Response(null, { status: 403 }));
      assert.equal((await loadStoredPreview(key, async () => fresh())).mesh, null);
    }
    built.resolve(fresh());
    assert.equal((await first).mesh, null);
    assert.equal((await loadStoredPreview(key, async () => fresh())).mesh?.origin, "stored");
  }
});

test("deleting one part while access checks are pending does not interrupt another part", async (t) => {
  const other = "b".repeat(64);
  const first = Promise.withResolvers<Response>();
  const second = Promise.withResolvers<Response>();
  t.mock.method(globalThis, "fetch", (url: string) => url.includes(other) ? second.promise : first.promise);
  const build = t.mock.fn(async () => fresh());
  const gone = loadStoredPreview(key, build);
  const current = loadStoredPreview(other, build);
  forgetPreviews([key]);
  first.resolve(allowed());
  second.resolve(Response.json({ mesh_hash: other, kept: true }));
  assert.equal((await gone).mesh, null);
  assert.equal((await current).mesh?.origin, "stored");
  assert.deepEqual(build.mock.calls.map(call => call.arguments), [[other]]);
});

test("legacy cleanup targets only the retired preview database, even when deletion is blocked", async (t) => {
  const requested: string[] = [];
  let event = "onblocked";
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: {
    deleteDatabase(db: string) {
      requested.push(db);
      const req: Record<string, () => void> = {};
      queueMicrotask(() => req[event]());
      return req;
    },
  } });
  t.after(() => { Reflect.deleteProperty(globalThis, "indexedDB"); });
  assert.equal(await retireLegacyPreviews(), false);
  event = "onsuccess";
  assert.equal(await retireLegacyPreviews(), true);
  assert.deepEqual(requested, ["scalecad-part-previews", "scalecad-part-previews"]);
});
