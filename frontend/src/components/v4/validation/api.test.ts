import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { browserWorkspace } from "../../../lib/workspace-binding.ts";

const hooks = registerHooks({ resolve(name, ctx, next) {
  if (name.startsWith("@/lib/")) return next(new URL(`../../../${name.slice(2)}.ts`, import.meta.url).href, ctx);
  return next(name, ctx);
} });
const api = await import("./api.ts");
hooks.deregister();

test("actuals preview and import each confirm membership and calibration stops when the selected shop changes", async t => {
  Object.defineProperty(globalThis, "window", { configurable: true, value: new EventTarget() });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  const file = new File(["part,qty\nA,1"], "actuals.csv");
  const requests: string[] = [];
  let active = "first";
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    return url.endsWith("/orgs")
      ? Response.json({ upload_mode: "standard", account_can_write: true, active_org_id: active, organizations: [{ org_id: active, is_active: true, org_role: "member" }] })
      : Response.json({ rows: [], mapping: { columns: {} } });
  });
  await assert.rejects(api.previewActuals(file, null, null));
  await assert.rejects(api.undoCalibration(), { status: 409 });
  assert.equal(requests.length, 0);
  assert(browserWorkspace.bind(12, "first"));
  const preview = await api.previewActuals(file, null, null);
  active = "next";
  await assert.rejects(api.importActuals(file, preview.mapping, {}));
  await assert.rejects(api.applyCalibration(["cnc"]), { status: 409 });
  assert.deepEqual(requests, ["/api/proxy/orgs", "/api/proxy/actuals/preview", "/api/proxy/orgs"]);
  for (const { arguments: [url, init] } of fetch.mock.calls) {
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("x-scalecad-account-id"), "12");
    assert.equal(headers.get("x-scalecad-workspace-id"), "first");
    if (String(url).endsWith("/orgs")) assert.equal(init?.body, undefined);
    else assert.equal(await ((init!.body as FormData).get("file") as File).text(), await file.text());
  }
});
