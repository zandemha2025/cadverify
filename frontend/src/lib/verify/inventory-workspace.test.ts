import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { browserWorkspace, UNCONFIRMED_WORKSPACE, WORKSPACE_CHANGED } from "../workspace-binding.ts";

const hooks = registerHooks({ resolve(name, ctx, next) {
  if (name === "@/lib/api-base") return next(new URL("../api-base.ts", import.meta.url).href, ctx);
  if (name === "@/lib/verify/library") return next(new URL("./library.ts", import.meta.url).href, ctx);
  if (/^\.{1,2}\/[^.]+$/.test(name)) return next(name + ".ts", ctx);
  return next(name, ctx);
} });
const { onboardLibrary, fetchLibrary } = await import("./library-api.ts");
const { importManifestCsv, fetchManifestCoverage } = await import("./triage-api.ts");
hooks.deregister();

test("a library, identity mapping and bill of materials stay in the workspace that selected them", async t => {
  const tab = new EventTarget();
  Object.defineProperty(globalThis, "window", { configurable: true, value: tab });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  let changes = 0;
  tab.addEventListener(WORKSPACE_CHANGED, () => changes++);
  const part = new File(["part"], "housing.stl"), other = new File(["other"], "蓋.step");
  const mapping = new File(["mapping"], "map.json"), csv = new File(["rows"], "bom.csv");
  const library = () => onboardLibrary([part, other], mapping);
  const manifest = () => importManifestCsv(csv);
  const calls: { path: string; headers: Headers; body?: BodyInit | null }[] = [];
  let status = 503, active = "shop";
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit = {}) => {
    calls.push({ path, headers: new Headers(init.headers), body: init.body });
    if (path === "/api/proxy/orgs") return Response.json({
      active_org_id: active, upload_mode: "standard", account_can_write: true,
      organizations: [{ is_active: true, org_id: active, org_role: "member" }],
    }, { status });
    return Response.json({ onboarded: 2, library_size: 2, imported: 1 });
  });
  async function blocked() {
    const start = calls.length;
    assert.equal((await library()).error, UNCONFIRMED_WORKSPACE);
    await assert.rejects(manifest(), { message: UNCONFIRMED_WORKSPACE });
    assert(calls.slice(start).every(call => call.path === "/api/proxy/orgs" && !call.body));
  }
  await blocked();
  assert.equal(calls.length, 0);
  assert(browserWorkspace.bind(72, "shop"));
  await blocked();
  assert.equal(calls.length, 2);
  status = 200;
  assert.equal((await library()).summary?.onboarded, 2);
  await manifest();
  assert.deepEqual(calls.slice(2).map(call => call.path), [
    "/api/proxy/orgs", "/api/proxy/identity/library/onboard", "/api/proxy/orgs", "/api/proxy/manifest/import",
  ]);
  const files = calls[3].body, rows = calls[5].body;
  assert(files instanceof FormData && rows instanceof FormData);
  assert.deepEqual(files.getAll("files").map(file => file instanceof File && file.name), ["housing.stl", "蓋.step"]);
  const attached = files.get("mapping");
  assert(attached instanceof File);
  assert.equal(await attached.text(), "mapping");
  assert.equal(rows.get("file"), csv);
  await fetchLibrary();
  assert.equal(calls.at(-1)?.path, "/api/proxy/identity/library");
  active = "other";
  await blocked();
  assert.equal(changes, 1);
  await assert.rejects(fetchLibrary());
  await assert.rejects(fetchManifestCoverage());
  assert.equal(calls.length, 8);
  for (const { headers } of calls) {
    assert.equal(headers.get("x-scalecad-account-id"), "72");
    assert.equal(headers.get("x-scalecad-workspace-id"), "shop");
  }
});
