import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { browserWorkspace } from "../../../lib/workspace-binding.ts";

const hooks = registerHooks({ resolve(name, ctx, next) {
  if (name === "../part/api") return next("data:text/javascript,export const fetchSourceKept=async()=>true,recheckStored=async()=>(await fetch('/recheck')).json()", ctx);
  if (name === "@sentry/nextjs" || name === "posthog-js") return next("data:text/javascript,export default {}", ctx);
  if (name.startsWith("@/lib/")) return next(new URL(`../../../${name.slice(2)}.ts`, import.meta.url).href, ctx);
  if (name.startsWith(".") && !name.endsWith(".ts") && ctx.parentURL?.includes("/frontend/src/")) return next(name + ".ts", ctx);
  return next(name, ctx);
} });
const { addScenario, getWb, loadSaved, matchesLocal, onRepriced, recost } = await import("./session.ts");
const { rememberGovernance } = await import("../records/api.ts");
hooks.deregister();

const shared = { is_public: true, share_url: "/synthetic", approval_status: "approved" };

function prices(t: TestContext, key: string, save = true, link = {}) {
  const reads: string[] = [];
  const history = Array.from({ length: 50 }, (_, i) => ({ ...link, id: `newer-${i}`, filename: "new.step", what_if: i ? null : "Other rates" }));
  Object.defineProperty(globalThis, "window", { configurable: true, value: Object.assign(new EventTarget(), { location: { origin: "https://test.invalid" } }) });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  assert.ok(browserWorkspace.bind(1, "test"));
  t.mock.method(globalThis, "fetch", async (path: string) => {
    const route = new URL(path, "https://test.invalid").pathname;
    if (route.endsWith("/cost-decisions")) return Response.json({ cost_decisions: history });
    if (route.endsWith("/catalog")) return Response.json({ rows: [{ part_key: key }] });
    if (route.endsWith("/shops")) return Response.json({ shops: [] });
    if (route === "/recheck") return Response.json({ cost: save ? { saved: { id: "edited" } } : {} });
    if (route.includes("/part-context/")) return Response.json({ context: null });
    const id = route.split("/cost-decisions/")[1];
    if (!id) throw new Error("Unexpected request");
    reads.push(id);
    if (id === "missing" || (id === "retry" && reads.length === 1)) return Response.json({}, { status: 404 });
    return Response.json({
      ...link, id: id === "wrong-id" ? "other" : id,
      mesh_hash: id === "wrong-part" ? "f".repeat(64) : key,
      filename: id + ".step",
      result: { quantities: [5], what_if: id === "what-if" ? { label: "More overhead" } : null },
    });
  });
  return reads;
}

test("a saved breakdown outside the first 50 records opens exactly once, with its own filename", async t => {
  const key = "a".repeat(64);
  const reads = prices(t, key);
  await Promise.all([loadSaved(key, "older"), loadSaved(key, "older")]);
  await loadSaved(key, "older");
  assert.equal(getWb().decision?.id, "older");
  assert.equal(getWb().filename, "older.step");
  assert.deepEqual(reads, ["older"]);
});

test("a missing, mismatched or empty record never displays the previous or latest price", async t => {
  const key = "b".repeat(64);
  const reads = prices(t, key);
  await loadSaved(key, null);
  assert.equal(getWb().decision?.id, "newer-1");
  for (const id of ["missing", "wrong-part", "wrong-id", ""]) {
    const opening = loadSaved(key, id);
    assert.equal(getWb().report, null);
    await opening;
    assert.equal(getWb().load.phase, "error");
    assert.match(getWb().load.error!, /saved price/);
    assert.equal(getWb().decision, null);
  }
  assert.deepEqual(reads, ["newer-1", "missing", "wrong-part", "wrong-id"]);
});

test("an explicit what-if, local scenarios and a fresh estimate survive workbench tab changes", async t => {
  const key = "c".repeat(64);
  const reads = prices(t, key);
  await loadSaved(key, "what-if");
  assert.equal(getWb().decision?.whatIf, "More overhead");
  addScenario({ label: "Trial", unit: 10, qty: 5, process: "fdm", material: "ABS", opts: getWb().opts });
  await recost(getWb().opts);
  await loadSaved(key, null);
  assert.equal(getWb().decision?.id, "edited");
  assert.equal(getWb().scenarios[0]?.material, "ABS");
  assert.deepEqual(reads, ["what-if"]);
});

test("a local estimate stays on tab changes but cannot stand in for its previous saved price", async t => {
  const key = "d".repeat(64);
  const reads = prices(t, key, false);
  await loadSaved(key, "saved");
  const fresh = await recost(getWb().opts);
  assert.ok(fresh);
  await loadSaved(key, null);
  assert.equal(getWb().report, fresh);
  assert.equal(getWb().decision, null);
  await loadSaved(key, "saved");
  assert.deepEqual(reads, ["saved", "saved"]);
  assert.notEqual(getWb().report, fresh);
  assert.equal(getWb().decision?.id, "saved");
});

test("Retry reads the same record, and switching mid-load shows only the final choice", async t => {
  const key = "e".repeat(64);
  const reads = prices(t, key);
  await loadSaved(key, "retry");
  assert.equal(getWb().load.phase, "error");
  await loadSaved(key, "retry");
  assert.equal(getWb().decision?.id, "retry");
  assert.deepEqual(reads, ["retry", "retry"]);
  await Promise.all([loadSaved(key, "first"), loadSaved(key, "last")]);
  assert.equal(getWb().decision?.id, "last");
});

test("unsaved estimates belong to one calculation in one tab and never read a fallback", async t => {
  const key = "9".repeat(64);
  const reads = prices(t, key, false);
  const updated: string[] = [];
  const stop = onRepriced((previous, next) => updated.push([previous.localId ?? previous.decision?.id, next.localId].join("/")));
  t.after(stop);
  await loadSaved(key, "base");
  assert.equal(getWb().localId, null);
  const r = await recost(getWb().opts);
  const first = getWb().localId;
  assert.ok(first);
  assert.equal(matchesLocal(getWb(), key, null, first), true);
  assert.equal(matchesLocal(getWb(), key, "base", first), false);
  assert.equal(matchesLocal(getWb(), "different", null, first), false);
  assert.equal(matchesLocal(getWb(), key, null, ""), false);
  await recost(getWb().opts);
  const second = getWb().localId;
  assert.ok(second);
  assert.notEqual(second, first);
  assert.notEqual(getWb().report, r);
  assert.equal(matchesLocal(getWb(), key, null, first), false);
  assert.deepEqual(updated, ["base/" + first, first + "/" + second]);
  assert.deepEqual(reads, ["base"]);
  await loadSaved(key, "base");
  assert.equal(getWb().localId, null);
  assert.equal(matchesLocal(getWb(), key, null, second), false);
});

test("editing a signed record clears the Workbench copy and history while preserving the draft scenario", async t => {
  const key = "7".repeat(64);
  const reads = prices(t, key, true, shared);
  const id = "newer-1";
  await loadSaved(key, id);
  addScenario({ label: "試作", unit: 10, qty: 5, process: "fdm", material: "ABS", opts: getWb().opts });
  const { scenarios, report } = getWb();
  assert.equal(getWb().decision?.share_url, shared.share_url);
  rememberGovernance(id, { is_public: false, share_url: null, approval_status: "unreviewed" });
  await loadSaved(key, id);
  assert.equal(getWb().decision?.share_url, null);
  assert.equal(getWb().decision?.is_public, false);
  assert.equal(getWb().decision?.approval_status, "unreviewed");
  assert.equal(getWb().decisions?.[1].is_public, false);
  assert.equal(getWb().decisions?.[1].share_url, null);
  assert.equal(getWb().decisions?.[2].share_url, shared.share_url);
  rememberGovernance("newer-2", { ...shared, share_url: "/replacement" });
  assert.equal(getWb().decisions?.[2].share_url, "/replacement");
  assert.equal(getWb().decision?.share_url, null);
  assert.equal(getWb().scenarios, scenarios);
  assert.equal(getWb().report, report);
  assert.deepEqual(reads, [id]);
});

test("a review retired during a slow Workbench read stays private when the tab is revisited", async t => {
  const key = "8".repeat(64);
  prices(t, key, true, shared);
  const opening = loadSaved(key, "newer-1");
  rememberGovernance("newer-1", { is_public: false, share_url: null, approval_status: "unreviewed" });
  await opening;
  await loadSaved(key, "newer-1");
  assert.equal(getWb().decision?.share_url, null);
  assert.equal(getWb().decisions?.[1].is_public, false);
  assert.equal(getWb().decision?.approval_status, "unreviewed");
});
