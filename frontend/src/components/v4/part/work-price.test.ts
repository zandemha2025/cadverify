import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { selectedMaterial } from "./material-choice.ts";
import { R } from "../routes.ts";
import * as prices from "./checked-record.ts";
import * as activation from "../../../lib/site/activation.ts";
import type { WorkItem } from "../work/work-bar";

const ts = createRequire(import.meta.url)("typescript");
const source = ts.transpileModule(readFileSync(new URL("./store.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const hash = "e7".repeat(32);

function tab() {
  const work = new Map<string, WorkItem>();
  const events: string[] = [];
  const jobs: Promise<void>[] = [];
  const api = {} as typeof import("./store");
  const run = async ({ materialClass }: { materialClass: string }) => ({
    validation: { geometry: { is_watertight: true } }, meshHash: hash,
    cost: { material_class: materialClass, saved: { id: "price-" + materialClass } },
  });
  const save = (item: WorkItem) => work.set(item.key, item);
  const drop = (key: string) => work.delete(key);
  const modules: Record<string, unknown> = {
    "@/lib/analytics": { track: (name: string) => events.push(name) },
    "@/lib/site/activation": activation,
    "../../../lib/workspace-binding.ts": { browserWorkspace: { confirmUpload: async () => true } },
    "@/lib/cad-file": { isSupportedCad: () => true },
    "@/lib/stl-validation": { clientStlIntegrityError: () => null },
    "@/lib/verify/part-context": { computeMeshHash: async () => hash },
    "@/lib/verify/assembly": { isAssemblyCandidate: () => false },
    "@/lib/verify/bodies": { isMultiBody: () => false },
    "@/lib/verify/busy": { retryWhileBusy: async () => ({ ok: false }) },
    "@/lib/verify/run": { runVerification: run },
    "./store-activity": { trackLocalWork: (fn: () => Promise<void>) => { jobs.push(fn()); } },
    "../work/work-bar": { registerWork: save, markWorkSeen: drop, removeWork: drop, forgetPartWork() {} },
    "../home/cache": { invalidateSavedParts() {} },
    "./material-choice": { selectedMaterial },
    "./mesh-cache": { forgetPreviews() {} },
    "./stored-check": { forgetStoredChecks() {} },
    "../routes": { R }, "./checked-record": prices,
  };
  runInNewContext(source, { exports: api, require: (name: string) => modules[name] ?? {},
    window: new EventTarget(), Event, File });
  const start = async (materialClass: string) => {
    const id = api.startCheck(new File(["same part"], materialClass + ".stl"), { materialClass });
    await Promise.all(jobs);
    assert.equal(api.getSession(id)?.status, "done");
    return id;
  };
  return { work, api, events, start };
}

test("same file, different materials keep distinct work links even after a late update", async () => {
  const { work, api, start } = tab();
  const a = await start("polymer");
  const b = await start("aluminum");
  assert.equal(work.get("check:" + a)?.href, R.part(hash, "price-polymer"));
  assert.equal(work.get("check:" + b)?.href, R.part(hash, "price-aluminum"));
  api.setPanel(a, false);
  assert.equal(api.sessionForKey(hash)?.id, b);
});

test("opening a direct check reports its own receipt only after focus, once", async () => {
  const { work, api, events, start } = tab();
  const a = await start("polymer");
  await start("aluminum");
  assert.equal(prices.takeSavedAnswer(hash, "price-polymer"), null);
  work.get("check:" + a)?.onOpen?.();
  assert.equal(work.has("check:" + a), false);
  assert.equal(work.size, 1);
  const next = prices.takeSavedAnswer(hash, "price-polymer");
  assert(next?.isCurrent());
  assert.equal(prices.takeSavedAnswer(hash, "price-polymer"), null);
  assert.deepEqual(events, ["saved_part_result_ready", "saved_part_result_ready"]);
  next.report();
  next.report();
  const session = api.getSession(a);
  assert(session);
  api.recordSavedResult(session);
  assert.deepEqual(events, ["saved_part_result_ready", "saved_part_result_ready", "saved_part_result_opened"]);
});

test("a different price or a workspace change cancels the arrival", async () => {
  for (const mode of ["different", "before", "after"]) {
    const { work, api, events, start } = tab();
    const id = await start("polymer");
    work.get("check:" + id)?.onOpen?.();
    if (mode === "before") api.forgetPartSessions();
    const arrival = prices.takeSavedAnswer(hash, mode === "different" ? "price-aluminum" : "price-polymer");
    if (mode === "after") {
      assert(arrival);
      api.forgetPartSessions();
      assert.equal(arrival.isCurrent(), false);
      arrival.report();
    } else assert.equal(arrival, null);
    assert.equal(prices.takeSavedAnswer(hash, "price-polymer"), null);
    assert.deepEqual(events, ["saved_part_result_ready"]);
  }
});
