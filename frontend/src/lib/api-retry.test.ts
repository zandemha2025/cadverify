import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mock, test } from "node:test";

const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === "sonner") return next("data:text/javascript,export const toast={error(){}}", context);
  if (specifier === "@sentry/nextjs") return next("data:text/javascript,export function captureException(){};export function captureMessage(){}", context);
  if (specifier === "@/lib/api-recovery") return next(new URL("./api-recovery.ts", import.meta.url).href, context);
  if (["./api-base", "./reconstruction-id", "./analytics"].includes(specifier)) return next(new URL(`${specifier}.ts`, import.meta.url).href, context);
  return next(specifier, context);
} });
const api = await import("./api.ts");
const { partCheckHeaders } = await import("./verify/check-id.ts");
hooks.deregister();

test("cost uploads omit automatic material and preserve an explicit polymer choice", async (t) => {
  const bodies: FormData[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit = {}) => {
    assert.ok(init.body instanceof FormData);
    bodies.push(init.body);
    return Response.json({});
  });
  const file = new File(["test CAD"], "part.step");
  for (const material_class of [null, "polymer", "steel", null]) {
    await api.costEstimate(file, {
      qty: "1", region: "auto", material_class, units: "mm", complexity: "moderate", cavities: 1,
    });
  }
  assert.deepEqual(bodies.map((body) => body.getAll("material_class")), [[], ["polymer"], ["steel"], []]);
});

test("failed compute and writes run once; reads and keyed submissions retain bounded retries", async () => {
  const calls: RequestInit[] = [];
  let reply = async () => Response.json({ detail: "Analysis exceeded 60s timeout." }, { status: 504 });
  const fetchMock = mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit = {}) => {
    calls.push(init);
    return reply();
  });
  const file = new File(["test CAD"], "part.step");
  try {
    for (const action of [
      () => api.validateFile(file),
      () => api.createRfqPackage({ decisionIds: ["saved"] }),
      () => api.approveCostDecision("saved", {}),
      () => api.reopenCostDecisionApproval("saved", {}),
      () => api.setCostDecisionDisposition("saved", {}, { disposition: null }),
    ]) {
      calls.length = 0;
      await assert.rejects(action(), /Analysis exceeded 60s timeout/);
      assert.equal(calls.length, 1, "A failed write or expensive upload must not run again automatically");
    }
    calls.length = 0;
    reply = async () => { throw new TypeError("Connection lost after submission"); };
    await assert.rejects(api.validateFile(file), /Connection interrupted.*refresh the saved list, and retry once/);
    assert.equal(calls.length, 1, "A transport failure does not prove that a write was rejected");

    calls.length = 0;
    reply = async () => calls.length === 1 ? new Response(null, { status: 503 }) : Response.json({ processes: [] });
    assert.deepEqual(await api.getProcesses(), { processes: [] });
    assert.equal(calls.length, 2);

    calls.length = 0;
    reply = async () => new Response(null, { status: 503 });
    await assert.rejects(api.getProcesses(), /could not finish/);
    assert.equal(calls.length, 3, "Read retries must stop at the existing limit");

    calls.length = 0;
    reply = async () => calls.length < 3 ? new Response(null, { status: 503 }) : Response.json({ job_id: "same-job" });
    const key = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    await api.submitReconstruction([new File(["test image"], "part.png")], undefined, undefined, key);
    assert.equal(calls.length, 3);
    assert.ok(calls.every(call => new Headers(call.headers).get("Idempotency-Key") === key));

    calls.length = 0;
    reply = async () => Response.json({ detail: "Cost analysis exceeded 60s timeout." }, { status: 504 });
    await assert.rejects(api.costEstimate(file, { qty: "1", region: "auto", material_class: "aluminum", units: "mm", complexity: "moderate", cavities: 1 }), /Cost analysis exceeded 60s timeout/);
    assert.equal(calls.length, 1);
  } finally { fetchMock.mock.restore(); }
});


test("one uploaded part shares its allowance ID across DFM, cost and preview", async () => {
  const ids: (string | null)[] = [];
  const fetchMock = mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit = {}) => {
    ids.push(new Headers(init.headers).get("x-part-check-id"));
    return Response.json({});
  });
  try {
    const file = new File(["CAD"], "part.stp");
    const id = partCheckHeaders(file)["x-part-check-id"];
    await api.validateFile(file, undefined, undefined, undefined, "mm", id);
    await api.costEstimate(file, { qty: "1", region: "auto", material_class: "aluminum", units: "mm", complexity: "moderate", cavities: 1 }, id);
    assert.deepEqual(ids, [id, id]);
    assert.equal(partCheckHeaders(file)["x-part-check-id"], id);
    const recheck = new File([file], file.name);
    assert.notEqual(partCheckHeaders(recheck)["x-part-check-id"], id);
  } finally { fetchMock.mock.restore(); }
});

test("review writes send the displayed revision and supplier terms without rounding", async (t) => {
  const writes: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    writes.push([init.method, JSON.parse(String(init.body ?? "null"))]);
    return Response.json({});
  });
  const version = { disposition_updated_at: "2026-11-01T11:20:12.300324Z", approved_at: null };
  const offer = { usd_each: 0.01451, source: "parts_list" as const };
  const supplier = { disposition: "supplier" as const, quantity: 50, expected_supplier: offer };
  await api.setCostDecisionDisposition("saved", version, supplier);
  await api.approveCostDecision("saved", version, "  Checked  ");
  await api.reopenCostDecisionApproval("saved", version);
  assert.deepEqual(writes, [
    ["PUT", { ...supplier, note: null, expected_review: version }],
    ["POST", { note: "Checked", expected_review: version }],
    ["DELETE", { expected_review: version }],
  ]);
});

test("an unconfirmed workspace receives no photographs", async (t) => {
  const { browserWorkspace, UNCONFIRMED_WORKSPACE } = await import("./workspace-binding.ts");
  browserWorkspace.bind(7, "shop");
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (path: string) => {
    calls.push(path);
    return new Response(null, { status: 503 });
  });
  const file = new File(["private"], "private.png");
  await assert.rejects(api.submitReconstruction([file]), { message: UNCONFIRMED_WORKSPACE });
  assert.deepEqual(calls, ["/api/proxy/orgs"]);
});

test("classic decision actions use the reviewed versions and never retry stale terms", async (t) => {
  const version = { approved_at: null, disposition_updated_at: "2026-01-01T11:00:08.987654+00:00" };
  const shown = { usd_each: 0.004, source: "parts_list" } as const;
  const writes: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit = {}) => {
    writes.push([init.method, JSON.parse(String(init.body))]);
    return Response.json({ code: "decision_changed", message: "Refresh the record and review the latest version." }, { status: 409 });
  });
  const supplier = { disposition: "supplier", quantity: 50, expected_supplier: shown } as const;
  await assert.rejects(api.setCostDecisionDisposition("saved", version, supplier), /Refresh the record/);
  await assert.rejects(api.approveCostDecision("saved", version, "Check"), /Refresh the record/);
  await assert.rejects(api.reopenCostDecisionApproval("saved", version), /Refresh the record/);
  assert.deepEqual(writes, [
    ["PUT", { ...supplier, note: null, expected_review: version }],
    ["POST", { note: "Check", expected_review: version }],
    ["DELETE", { expected_review: version }],
  ]);
});
