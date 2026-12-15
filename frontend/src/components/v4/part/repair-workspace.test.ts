import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import * as binding from "../../../lib/workspace-binding.ts";
import * as recovery from "../../../lib/api-recovery.ts";
import * as standing from "../records/standing.ts";
import * as review from "../../../lib/decision-review.ts";
import * as outcome from "../fix/repair-outcome.ts";
import * as jobs from "./kept-job-model.ts";

const ts = createRequire(import.meta.url)("typescript");
const file = new File(["synthetic"], "piece.stl");
const hash = "a".repeat(64);
const stored = `/api/proxy/parts/${hash}/repair`;
const local = "/api/proxy/validate/repair";
const orgs = "/api/proxy/orgs";
const missing = () => Response.json({}, { status: 404 });
const changed = () => Response.json({ code: "workspace_changed" }, {
  status: 409, headers: { "x-scalecad-workspace-changed": "1" },
});
const role = (org_role = "member") => Response.json({
  upload_mode: "standard", account_can_write: true, active_org_id: "first", organizations: [{ is_active: true, org_id: "first", org_role }],
});
const repaired = () => Response.json({ repair_applied: true, repaired_file_b64: btoa("repaired") });
const queued = { check_id: "test", source: "kept", action: "repair", stage: "queued", status: "queued" };

// Exercise the actual Part and Records request paths without mounting React or starting a worker.
const compiled = new Map<string, string>();
function session(reply: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: string[] = [];
  const headers: string[][] = [];
  const work: string[] = [];
  let timers = 0;
  const send = async (url: string, init: RequestInit = {}) => {
    const h = new Headers(init.headers);
    headers.push([h.get(binding.ACCOUNT_HEADER) ?? "", h.get(binding.WORKSPACE_HEADER) ?? ""]);
    calls.push(url);
    return reply(url, init);
  };
  const tab = binding.workspaceBinding(() => {}, send);
  assert(tab.bind(12, "first"));
  const lib: Record<string, unknown> = {
    "@/lib/workspace-binding": { ...binding, browserWorkspace: tab, workspaceFetchRequired: tab.required },
    "@/lib/api-base": { API_BASE: "/api/proxy" },
    "@/lib/api-recovery": recovery,
    "../../../lib/decision-review.ts": review,
    "./standing": standing,
    "../fix/repair-outcome": outcome,
    "./kept-job-model": jobs,
    "../work/work-bar": {
      registerWork: ({ state }: { state: string }) => work.push(state),
      removeWork: () => work.push("removed"),
    },
    "next/dynamic": () => null,
    react: { useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(), useEffect: (run: () => void) => run() },
  };
  function load(path: string) {
    if (!compiled.has(path)) compiled.set(path, ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
      fileName: path, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText);
    const exports = {};
    runInNewContext(compiled.get(path)!, {
      exports, require: (key: string) => lib[key] ?? {}, fetch: send, Error, atob, File, Blob, URL, URLSearchParams, FormData, AbortSignal,
      setTimeout(done: () => void) {
        if (++timers > 4) throw new Error("Still polling after losing access");
        done();
      },
    });
    return exports;
  }
  lib["./kept-job"] = load("./kept-job.ts");
  const fixes = load("../fix/server.ts") as typeof import("../fix/server");
  lib["../fix/server"] = fixes;
  const part = load("./repair.tsx") as typeof import("./repair");
  const records = load("../records/api.ts") as typeof import("../records/api");
  return { part, records, fixes, calls, work, assertBound: () => assert.deepEqual(headers, calls.map(() => ["12", "first"])) };
}

test("a missing stored file cannot send CAD to a switched workspace, even on re-selection", async () => {
  const s = session(url => url === stored ? missing() : url === orgs ? changed() : repaired());
  const initial = await s.part.repairPart(hash, null);
  assert(initial.s === "error" && initial.notKept);
  const retry = await s.part.repairPart(hash, file);
  assert.equal(retry.s, "error");
  assert.equal((await s.part.repairPart(null, file)).s, "error");
  await assert.rejects(s.records.repairFile(file), /workspace/i);
  assert.deepEqual(s.calls, [stored, stored, orgs]);
  s.assertBound();
});

test("a conflict on the stored copy never falls back to a file upload", async () => {
  const s = session(() => changed());
  const result = await s.part.repairPart(hash, file);
  assert(result.s === "error" && !result.notKept && /workspace/i.test(result.msg));
  assert.deepEqual(s.calls, [stored]);
  s.assertBound();
});

test("a workspace change between repair and retrieval does not produce a usable saved file", async () => {
  const s = session(url => url === stored ? Response.json({
    repair_applied: true, repaired: { filename: "fixed.stl", mesh_hash: "fixed" },
  }) : changed());
  const result = await s.part.repairPart(hash, file);
  assert(result.s === "error" && !result.notKept && /workspace/i.test(result.msg));
  assert.deepEqual(s.calls, [stored, "/api/proxy/parts/fixed/fixed-file"]);
  s.assertBound();
});

test("a stale tab cannot apply a stored fix to the same hash in another workspace", async () => {
  const path = `/api/proxy/parts/${hash}/fixes`;
  const s = session((url, init) => url === path ? Response.json({ available: true })
    : new Headers(init.headers).has(binding.WORKSPACE_HEADER) ? changed() : Response.json({ applied: true }));
  assert(await s.fixes.loadServerOptions(hash));
  const result = await s.fixes.applyServerFix(hash, "heal_brep", { qty: [2] });
  assert(result.s === "error" && /workspace/i.test(result.msg));
  assert.deepEqual(s.calls, [path, path + "/heal_brep?qty=2"]);
  s.assertBound();
});

test("a new viewer role or a failed confirmation prevents either repair upload", async () => {
  for (const response of [() => role("viewer"), () => Response.json({}, { status: 503 })]) {
    for (const screen of ["records", "part"]) {
      const s = session(url => url === orgs ? response() : repaired());
      if (screen === "records") await assert.rejects(s.records.repairFile(file), /workspace/i);
      else assert.equal((await s.part.runRepair(file)).s, "error");
      assert.deepEqual(s.calls, [orgs]);
      s.assertBound();
    }
  }
});

test("a member can repair the selected file from Part and Records after a genuine 404", async () => {
  const uploaded: File[] = [];
  const s = session((url, init) => {
    if (url === orgs) return role();
    if (url === stored) return missing();
    uploaded.push((init.body as FormData).get("file") as File);
    return repaired();
  });
  const result = await s.part.repairPart(hash, file);
  assert(result.s === "fixed");
  assert.equal(await result.file.text(), "repaired");
  URL.revokeObjectURL(result.url);
  assert((await s.records.repairFile(file)).repair_applied);
  assert.deepEqual(s.calls, [stored, orgs, local, orgs, local]);
  assert.deepEqual(uploaded, [file, file]);
  s.assertBound();
});

test("a worker access refusal ends the wait without resubmitting CAD or retrying forever", async () => {
  for (const status of [401, 403, 404, 409]) {
    const s = session(url => url === stored ? Response.json(queued, { status: 202 })
      : status === 409 ? changed() : Response.json({}, { status }));
    const result = await s.part.repairPart(hash, file);
    assert(result.s === "error" && !result.notKept && /workspace|sign in|access/i.test(result.msg));
    assert.deepEqual(s.calls, [stored, "/api/proxy/checks/test"]);
    assert.notEqual(s.work.at(-1), "running");
    s.assertBound();
  }
});

test("a dropped worker poll recovers and fetches the repaired copy in the same workspace", async () => {
  let reads = 0;
  const s = session(url => {
    if (url === stored + "?qty=2%2C5&material_class=polymer") return Response.json(queued, { status: 202 });
    if (url.endsWith("/fixed-file")) return new Response("repaired");
    return ++reads === 1 ? Response.json({}, { status: 503 }) : Response.json({
      ...queued, status: "done", result: { repair_applied: true, repaired: { filename: "fixed.stl", mesh_hash: "fixed" } },
    });
  });
  const result = await s.part.repairPart(hash, file, { qty: [2, 5], materialClass: "polymer" });
  assert(result.s === "fixed" && result.saved?.hash === "fixed");
  assert.equal(await result.file.text(), "repaired");
  URL.revokeObjectURL(result.url);
  assert.equal(reads, 2);
  assert(!s.calls.includes(local));
  s.assertBound();
});

test("another worker job cannot supply the requested repair", async () => {
  const s = session(url => url === stored ? Response.json(queued, { status: 202 }) : Response.json({
    ...queued, check_id: "other", status: "done",
    result: { repair_applied: true, repaired_file_b64: btoa("other"), repaired: { filename: "different.stl", mesh_hash: "other" } },
  }));
  const result = await s.part.repairPart(hash, file);
  assert(result.s === "error" && !result.notKept);
  assert.deepEqual(s.calls, [stored, "/api/proxy/checks/test"]);
});

test("Compare refuses records from a changed account and blocks a subsequent approval", async () => {
  const s = session((_url, init) => new Headers(init.headers).has(binding.ACCOUNT_HEADER) ? changed() : Response.json({ id: "other" }));
  s.records.useRecords(["one", "two"]);
  await new Promise(resolve => setImmediate(resolve));
  const rows = s.records.useRecords(["one", "two"]);
  assert(rows.every(row => row.detail === null && /workspace/i.test(row.error ?? "")));
  await assert.rejects(s.records.approve("one", "approve", { approved_at: null, disposition_updated_at: null }), { status: 409 });
  assert.deepEqual(s.calls, ["/api/proxy/cost-decisions/one", "/api/proxy/cost-decisions/two"]);
  s.assertBound();
});

test("Records sends the version that was read and surfaces a conflicting decision once", async () => {
  const writes: unknown[] = [];
  const stamp = { disposition_updated_at: "2026-01-02T10:00:00.000003+00:00", approved_at: null };
  const terms = { usd_each: null, source: null };
  const s = session((url, init) => {
    writes.push([url, init.method, JSON.parse(String(init.body))]);
    return Response.json({ code: "decision_changed", message: "Review the latest version." }, { status: 409 });
  });
  const choice = { disposition: "supplier", quantity: 50, note: "Keep", expected_supplier: terms } as const;
  const conflict = { status: 409, message: "Review the latest version." };
  await assert.rejects(s.records.setOutcome("one", choice, stamp), conflict);
  await assert.rejects(s.records.approve("one", "Review", stamp), conflict);
  await assert.rejects(s.records.reopen("one", stamp), conflict);
  assert.deepEqual(writes, [
    ["/api/proxy/cost-decisions/one/disposition", "PUT", { ...choice, expected_review: stamp }],
    ["/api/proxy/cost-decisions/one/approve", "POST", { note: "Review", expected_review: stamp }],
    ["/api/proxy/cost-decisions/one/approve", "DELETE", { expected_review: stamp }],
  ]);
  s.assertBound();
});

test("a changed supplier price invalidates only the affected cached approvals", async () => {
  const s = session(url => Response.json({
    id: url.split("/").at(-1), mesh_hash: url.endsWith("unrelated") ? "other" : "piece",
    approval_status: "approved", user_disposition: "supplier",
    disposition_basis: { supplier: true, quantity: 50, usd_each: 0.014513, price_source: "parts_list" },
  }));
  const ids = ["one", "two", "unrelated"];
  s.records.useRecords(ids);
  await new Promise(resolve => setImmediate(resolve));
  s.records.rememberSupplierPrice("piece", { usd_each: 0.014513, source: "you" });
  const rows = s.records.useRecords(ids);
  assert.deepEqual(Array.from(rows, row => !!row.detail?.supplier_basis_changed), [true, true, false]);
  assert.equal(rows[0].detail?.disposition_basis?.price_source, "parts_list");
  s.records.rememberSupplierPrice("piece", { usd_each: 0.014513, source: "parts_list" });
  assert.equal(s.records.useRecords(ids)[0].detail?.supplier_basis_changed, false);
  s.records.rememberSupplierPrice("piece", null);
  assert.equal(s.records.useRecords(ids)[0].detail?.supplier_basis_changed, true);
});

test("an approval edit updates only the chosen record's link in both the sheet and the shared count", async () => {
  const active = {
    is_public: true, share_url: "/synthetic", share_status: "active",
    share_created_at: "2026-01-01T12:00:00Z", share_expires_at: "2026-02-01T12:00:00Z",
    share_ended_at: null, share_end_date_added: true,
  };
  const ended = {
    ...active, is_public: false, share_url: null, share_status: "off",
    share_ended_at: "2026-01-12T11:22:33.000456Z", share_end_date_added: false,
  };
  const never = {
    is_public: false, share_url: null, share_status: null, share_created_at: null, share_expires_at: null,
    share_ended_at: null, share_end_date_added: false,
  };
  const sibling = { id: "two", approval_status: "approved", ...active, share_url: "/sibling" };
  for (const action of ["withdraw", "edit", "reopen", "approve", "unchanged", "never"]) {
    const first = { id: "one", approval_status: action === "approve" ? "unreviewed" : "approved",
      ...(action === "never" ? never : active) };
    const expected = action === "unchanged" ? active : action === "never" ? never : ended;
    const approval = action === "approve" || action === "unchanged" ? "approved" : "unreviewed";
    const s = session((url, init) => {
      if (url.endsWith("limit=50")) return Response.json({ cost_decisions: [first, sibling] });
      if (url.endsWith("/one")) return Response.json(first);
      assert.equal(init.method, action === "reopen" ? "DELETE" : action === "approve" ? "POST" : "PUT");
      return Response.json({ id: first.id, approval_status: approval, ...expected });
    });
    s.records.useRecordList();
    s.records.useRecord("one");
    await new Promise(resolve => setImmediate(resolve));
    const before = s.records.useRecord("one").detail!;
    assert.equal(before.share_url, first.share_url);
    if (action === "reopen") await s.records.reopen("one", before);
    else if (action === "approve") await s.records.approve("one", "", before);
    else await s.records.setOutcome("one", {
      disposition: action === "withdraw" ? null : "supplier", note: action === "edit" ? "確認" : "same",
    }, before);
    s.records.rememberGovernance("one", { approval_note: null });
    const rows = s.records.useRecordList().rows!;
    assert.equal(rows.filter(r => r.is_public).length, action === "unchanged" ? 2 : 1, action);
    assert.deepEqual(rows[1], sibling);
    for (const row of [s.records.useRecord("one").detail!, rows[0]]) {
      assert.equal(row.approval_status, approval);
      for (const [k, v] of Object.entries(expected)) assert.equal(Reflect.get(row, k), v, action + " " + k);
    }
    assert.equal(s.calls.length, 3);
  }
});

test("slow record reads cannot restore a link switched off from Part while they were in flight", async () => {
  const original = { id: "one", is_public: true, share_url: "/synthetic", approval_status: "approved" };
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => { finish = resolve; });
  const s = session(async url => {
    await waiting;
    return Response.json(url.endsWith("limit=50") ? { cost_decisions: [original] } : original);
  });
  s.records.useRecordList();
  s.records.useRecord("one");
  await new Promise(resolve => setImmediate(resolve));
  s.records.rememberGovernance("one", { is_public: false, share_url: null, share_status: "off" });
  s.records.rememberGovernance("one", { approval_status: "unreviewed" });
  finish();
  await new Promise(resolve => setImmediate(resolve));
  for (const loaded of [s.records.useRecord("one").detail!, s.records.useRecordList().rows![0]]) {
    assert.equal(loaded.share_url, null);
    assert.equal(loaded.share_status, "off");
    assert.equal(loaded.is_public, false);
    assert.equal(loaded.approval_status, "unreviewed");
  }
});
