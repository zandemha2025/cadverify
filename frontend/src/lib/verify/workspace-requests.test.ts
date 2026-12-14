import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { browserWorkspace } from "../workspace-binding.ts";

const hooks = registerHooks({ resolve(name, ctx, next) {
  if (name === "@/lib/api-base") return next(new URL("../api-base.ts", import.meta.url).href, ctx);
  if (/^\.{1,2}\/[^.]+$/.test(name)) return next(name + ".ts", ctx);
  return next(name, ctx);
} });
const { importGroundTruthCsv, effectiveRateCard } = await import("./calibration-api.ts");
const { fetchMachineCatalog } = await import("./machine-catalog-api.ts");
const { importMachinesCsv } = await import("./machine-api.ts");
const { measureContextFit } = await import("./context-fit.ts");
const { listDesigns, archiveDesign } = await import("../designs-api.ts");
hooks.deregister();

test("shop files, fit and design edits stay bound after a retry and stop on a changed workspace", async t => {
  const tab = new EventTarget();
  Object.defineProperty(globalThis, "window", { configurable: true, value: tab });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  const csv = new File(["x"], "test.csv"), part = new File(["p"], "one.stl"), context = new File(["c"], "two.stl");
  const fit = () => measureContextFit(part, context, "auto", [0, 0, 0], { part: "mm", context: "inch" });
  const seen: { path: string; headers: Headers; body?: BodyInit | null }[] = [];
  let reads = 0, status = 503;
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit = {}) => {
    seen.push({ path, body: init.body, headers: new Headers(init.headers) });
    if (path.endsWith("/orgs")) return Response.json({
      upload_mode: "standard", account_can_write: true, active_org_id: "shop", organizations: [{ is_active: true, org_role: "member", org_id: "shop" }],
    }, { status });
    if (path.endsWith("/designs") && ++reads === 1) throw new Error("lost reply");
    if (path.endsWith("/designs/one")) return new Response(null, { status: 409, headers: { "x-scalecad-workspace-changed": "1" } });
    return Response.json({ designs: [], templates: [] });
  });
  assert(browserWorkspace.bind(72, "shop"));
  for (const post of [() => importMachinesCsv(csv), () => importGroundTruthCsv(csv), fit]) {
    await assert.rejects(post(), /confirm the active workspace/i);
  }
  assert.deepEqual(seen.map(c => [c.path, c.body]), Array(3).fill(["/api/proxy/orgs", undefined]));
  status = 200;
  await importMachinesCsv(csv);
  await importGroundTruthCsv(csv);
  await fit();
  const forms = seen.filter(c => c.body instanceof FormData).map(c => c.body as FormData);
  assert.equal(forms.length, 3);
  assert.equal(forms[0].get("file"), csv);
  assert.equal(forms[1].get("file"), csv);
  assert.equal(forms[2].get("part_a"), part);
  assert.equal(forms[2].get("part_b"), context);
  await effectiveRateCard();
  await fetchMachineCatalog();
  assert.deepEqual(await listDesigns(), []);
  assert.equal(reads, 2);
  await assert.rejects(archiveDesign("one"), { status: 409 });
  assert.equal(browserWorkspace.identity(), null);
  const stopped = seen.length;
  await assert.rejects(archiveDesign("two"));
  await assert.rejects(fit());
  assert.equal(seen.length, stopped);
  for (const { headers } of seen) {
    assert.equal(headers.get("x-scalecad-account-id"), "72");
    assert.equal(headers.get("x-scalecad-workspace-id"), "shop");
  }
});
