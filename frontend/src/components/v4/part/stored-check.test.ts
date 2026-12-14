import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import * as binding from "../../../lib/workspace-binding.ts";
import * as activation from "../../../lib/site/activation.ts";
import * as cache from "../home/cache.ts";
import * as routes from "../routes.ts";
import * as checked from "./checked-record.ts";
import * as material from "./material-choice.ts";
import * as steps from "./stored-check-model.ts";

const ts = createRequire(import.meta.url)("typescript");
const source = ts.transpileModule(readFileSync(new URL("./stored-check.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const pick = () => new File(["abcd"], "part.stl");
const hash = "9a".repeat(32);
const waiting = { check_id: "job", upload_id: "U", status: "queued", mesh_hash: null, filename: "part.stl", size_bytes: 4 };
const done = { ...waiting, status: "done", mesh_hash: hash, cost_decision_id: "price-A", analysis_id: "scan-A" };
const saved = "/app/part/" + hash + "?record=price-A";

// Read the actual result and charge labels without a browser or a live account.
const view = ts.transpileModule(readFileSync(new URL("./stored-check-view.tsx", import.meta.url), "utf8"), {
  fileName: "stored-check-view.tsx", compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
function render(check: NonNullable<ReturnType<typeof import("./stored-check").getStoredCheck>>) {
  const modules = createRequire(import.meta.url);
  const lib: Record<string, unknown> = {
    react: modules("react"), "react/jsx-runtime": modules("react/jsx-runtime"),
    "next/navigation": { useRouter: () => ({}) }, "next/link": { default: "a" },
    "@/lib/upload-limit": { sizeText: String }, "../ui": { cx: () => "card" },
    "../routes": routes, "../onboard/first-run": { MATERIALS: [["polymer", "Plastic"]] },
    "./material-choice": material, "./stored-check": { useStoredCheck: () => check }, "./stored-check-model": steps,
  };
  const exports = {} as typeof import("./stored-check-view");
  runInNewContext(view, { exports, require: (name: string) => lib[name] ?? {} });
  return modules("react-dom/server").renderToStaticMarkup(modules("react").createElement(exports.StoredCheckView, { id: check.id }));
}

function session(reply: (path: string, init: RequestInit) => Response, capture?: (signal: AbortSignal) => void) {
  const calls: string[] = [];
  const cleared: string[] = [];
  const work: string[] = [];
  const links: string[] = [];
  let openStoredCheck: (() => void) | undefined;
  const send = async (path: string, init: RequestInit = {}) => {
    const h = new Headers(init.headers);
    calls.push([path, h.get(binding.ACCOUNT_HEADER), h.get(binding.WORKSPACE_HEADER)].join("/"));
    if (path.endsWith("/orgs")) return Response.json({
      upload_mode: "standard", account_can_write: true, active_org_id: "A", organizations: [{ org_id: "A", is_active: true, org_role: "member" }],
    });
    return reply(path, init);
  };
  const tab = binding.workspaceBinding(() => {}, send);
  tab.bind(12, "A");
  const lib: Record<string, unknown> = {
    "../../../lib/workspace-binding.ts": { ...binding, browserWorkspace: tab, workspaceFetch: tab.request, workspaceFetchRequired: tab.required },
    "@/lib/api-base": { API_BASE: "/api/proxy" },
    "@/lib/api/part-upload": {
      uploadPart: async (_file: File, _progress: unknown, signal: AbortSignal) => {
        capture?.(signal);
        return { uploadId: "U", resumeKey: "resume" };
      },
      forgetResume: (key: string) => cleared.push(key),
    },
    "@/lib/upload-limit": { sizeText: String },
    "@/lib/link-import": { readLink: () => ({ ok: false }) },
    "../routes": routes, "./checked-record": checked, "./stored-check-model": steps,
    "../home/cache": cache, "./material-choice": material,
    "../work/work-bar": {
      registerWork: (entry: { state: string; href: string; openStoredCheck?: () => void }) => {
        work.push(entry.state);
        links.push(entry.href);
        openStoredCheck = entry.openStoredCheck;
      },
      removeWork: () => {}, markWorkSeen: () => {}, pausedUploadKey: String,
    },
    "./store-activity": { trackLocalWork: (run: () => unknown) => run() },
  };
  const events: unknown[][] = [];
  Object.assign(lib, {
    "@/lib/analytics": { track: (...args: unknown[]) => events.push(args) },
    "@/lib/site/activation": activation,
  });
  const api = {} as typeof import("./stored-check");
  let waits = 0;
  runInNewContext(source, {
    exports: api, require: (name: string) => lib[name] ?? {},
    window: new EventTarget(), Event, AbortSignal, AbortController,
    setTimeout: (run: () => void) => { if (++waits < 4) run(); },
  });
  return { api, calls, cleared, work, links, events, openFromBar: () => openStoredCheck?.(), flush: () => new Promise(resolve => setImmediate(resolve)) };
}

test("a lost reply can recover an existing job only for the intended upload", async () => {
  for (const id of ["U", "wrong"]) {
    const s = session(() => Response.json({ ...done, upload_id: id }));
    const localId = s.api.startStoredCheck(pick(), { materialClass: "polymer" });
    await s.flush();
    const check = s.api.getStoredCheck(localId)!;
    assert.equal(check.phase, id === "U" ? "done" : "failed");
    assert.equal(check.key, id === "U" ? hash : null);
    assert.equal(s.links.includes(saved), id === "U");
    assert.deepEqual(s.cleared, id === "U" ? ["resume"] : []);
  }
});

test("clearing this account’s work cancels its pending upload before check submission", async () => {
  let transfer: AbortSignal | undefined;
  const s = session(() => Response.json(done), signal => { transfer = signal; });
  const id = s.api.startStoredCheck(pick());
  s.api.forgetStoredChecks();
  await s.flush();
  assert(transfer?.aborted);
  assert.equal(s.api.getStoredCheck(id), null);
  assert.deepEqual(s.calls, []);
});

test("a material change conflicts with the prior check and releases only the obsolete resume key", async () => {
  for (const code of ["stored_check_options_changed", "workspace_changed"]) {
    const s = session(() => Response.json({ detail: { code, message: "Review the original check." } }, { status: 409 }));
    const id = s.api.startStoredCheck(pick(), { materialClass: "steel" });
    await s.flush();
    const check = s.api.getStoredCheck(id)!;
    assert.equal(check.phase, "failed");
    assert.equal(check.failure?.code, code);
    assert.equal(check.failure?.retry, false);
    assert.deepEqual(s.cleared, code === "stored_check_options_changed" ? ["resume"] : []);
    assert.equal(check.key, null);
    if (code === "stored_check_options_changed") {
      const html = render(check);
      assert.match(html, /Records/);
      assert.doesNotMatch(html, /Nothing was charged|Not checked|Upload checked/);
    }
  }
});

test("the material locks at submission and a lost reply makes no claim about charges or completed steps", async () => {
  let submitted = "", accepted = false;
  const s = session((_path, init) => {
    submitted = JSON.parse(String(init.body)).material_class;
    accepted = s.api.setStoredMaterial(id, "polymer");
    return Response.json({}, { status: 503 });
  });
  const id = s.api.startStoredCheck(pick());
  assert(s.api.setStoredMaterial(id, "steel"));
  await s.flush();
  assert.equal(submitted, "steel");
  assert.equal(accepted, false);
  const check = s.api.getStoredCheck(id)!;
  assert.equal(check.materialClass, "steel");
  const html = render(check);
  assert.match(html, /Check not confirmed/);
  assert.doesNotMatch(html, /Nothing was charged|Nothing after this step ran|Not checked|Upload checked/);
});

test("loss of access stops both a restored check and an active poll", async () => {
  for (const restore of [true, false]) {
    for (const status of [401, 403, 404, 409]) {
      let reads = 0;
      const s = session(path => {
        if (path.endsWith("/checks")) return Response.json(waiting);
        return ++reads === 1 ? Response.json({}, { status }) : Response.json(done);
      });
      const id = restore ? s.api.followServerCheck("job") : s.api.startStoredCheck(pick());
      await s.flush();
      const check = s.api.getStoredCheck(id)!;
      assert.equal(check.phase, "failed");
      assert.equal(check.key, null);
      assert.equal(check.failure?.retry, false);
      assert.equal(reads, 1);
      assert(s.calls.every(path => path.endsWith("/12/A")));
      assert.notEqual(s.work.at(-1), "running");
    }
  }
});

test("a transient poll recovers, but a reply naming another check is never shown", async () => {
  for (const id of ["job", "other"]) {
    let reads = 0;
    const s = session(() => ++reads === 1 ? Response.json({}, { status: 503 }) : Response.json({ ...done, check_id: id }));
    const localId = s.api.followServerCheck("job");
    await s.flush();
    const check = s.api.getStoredCheck(localId)!;
    assert.equal(check.phase, id === "job" ? "done" : "failed");
    assert.equal(check.key, id === "job" ? hash : null);
    assert.equal(s.links.includes(saved), id === "job");
    assert.equal(reads, 2);
  }
});

test("completion refreshes Home and a failed price stays on this job", async () => {
  for (const error of [null, "Unavailable"]) {
    const s = session(() => Response.json({ ...done, cost_error: error }));
    const path = "/cost-decisions?limit=100";
    await cache.cached(path, true, async () => "before");
    let refreshes = 0;
    const unsubscribe = cache.onSavedPartsChanged(() => { refreshes++; });
    try {
      const id = s.api.followServerCheck("job");
      await s.flush();
      const result = s.api.getStoredCheck(id)!;
      assert.equal(result.phase, "done");
      assert.equal(result.answer?.priceHref, error ? null : saved);
      assert.equal(result.answer?.analysisHref, "/app/parts/analyses/scan-A");
      assert.equal(s.links.at(-1), error ? "/app/check?job=job" : saved);
      assert.equal(refreshes, 1);
      assert.equal(await cache.cached(path, false, async () => "after"), "after");
    } finally {
      unsubscribe();
      cache.forget(path);
    }
  }
});

test("a recovered measurement reports the server’s material without offering a previous price", async () => {
  const s = session(() => Response.json({ ...done, material_class: "polymer", cost_error: "Synthetic error" }));
  const id = s.api.followServerCheck("job");
  await s.flush();
  const check = s.api.getStoredCheck(id)!;
  assert.equal(check.materialClass, "polymer");
  assert.equal(s.api.setStoredMaterial(id, "steel"), false);
  const html = render(check);
  assert.match(html, /Plastic/);
  assert.match(html, /href="\/app\/parts\/analyses\/scan-A"/);
  assert.doesNotMatch(html, /Open result|Material class|Synthetic error|record=price-A/);
});

test("the exact saved price gets one arrival after a check begun in this tab", async () => {
  const s = session(() => Response.json(done));
  const id = s.api.startStoredCheck(pick());
  await s.flush();
  assert.equal(s.api.getStoredCheck(id)?.phase, "done");
  assert.equal(s.api.takeStoredArrival(hash, "price-A"), null, "a background completion cannot take focus");
  s.api.markStoredOpened(id);
  assert.equal(s.api.takeStoredArrival(hash, "price-A"), id);
  s.api.markStoredOpened(id);
  assert.equal(s.api.takeStoredArrival(hash, "price-A"), null, "History never replays a first visit");
});

test("opening the completed bar item claims the same saved answer exactly once", async () => {
  const s = session(() => Response.json(done));
  const id = s.api.startStoredCheck(pick());
  await s.flush();
  s.openFromBar();
  assert.equal(s.api.getStoredCheck(id)?.opened, true);
  assert.equal(s.api.takeStoredArrival(hash, "price-A"), id);
  s.openFromBar();
  assert.equal(s.api.takeStoredArrival(hash, "price-A"), null);
  s.api.forgetStoredChecks();
  assert.equal(s.api.getStoredCheck(id), null);
});

test("worker focus excludes mismatches, old jobs, cleared work and incomplete answers", async () => {
  for (const scenario of ["other part", "other price", "reload", "cleared", "no analysis", "unpriced"]) {
    const reply = { ...done, analysis_id: scenario === "no analysis" ? null : done.analysis_id,
      cost_error: scenario === "unpriced" ? "No saved price" : null };
    const s = session(() => Response.json(reply));
    const id = scenario === "reload" ? s.api.followServerCheck("job") : s.api.startStoredCheck(pick());
    await s.flush();
    assert.equal(s.api.getStoredCheck(id)?.phase, "done");
    s.api.markStoredOpened(id);
    if (scenario === "cleared") s.api.forgetStoredChecks();
    assert.equal(s.api.takeStoredArrival(scenario === "other part" ? "7a".repeat(32) : hash,
      scenario === "other price" ? "price-B" : "price-A"), null, scenario);
    assert.equal(s.api.takeStoredArrival(hash, "price-A"), null, scenario + " must not leave a pending focus");
  }
});

test("worker outcomes require a confirmed job started here and send no design details", async () => {
  for (const response of [done, { ...done, analysis_id: null }, { ...done, cost_error: "fixture-private" },
    { ...waiting, status: "failed", error: { code: "CHECK_FAILED", message: "fixture-private" } }]) {
    const s = session(() => Response.json(response));
    const id = s.api.startStoredCheck(pick());
    await s.flush();
    s.api.markStoredOpened(id);
    const event = response === done ? ["saved_part_result_ready"] :
      ["check_failed", { tool: "verification", error_code: "worker_result_unavailable" }];
    assert.deepEqual(JSON.parse(JSON.stringify(s.events)), [event]);
    const restored = session(() => Response.json(response));
    restored.api.followServerCheck("job");
    await restored.flush();
    assert.deepEqual(restored.events, []);
  }
  const unknown = session(() => Response.json({ ...done, upload_id: "other" }));
  unknown.api.startStoredCheck(pick());
  await unknown.flush();
  assert.deepEqual(unknown.events, []);
});
