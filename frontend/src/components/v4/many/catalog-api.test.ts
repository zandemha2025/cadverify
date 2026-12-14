import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import { refusalTitle } from "./catalog-model.ts";
import { storedZip } from "./catalog-zip.ts";

const orgs = "/api/proxy/orgs";
const changed = { status: 409, code: "workspace_changed" };
const zip = new File(["x"], "parts.zip");
const input = { zip, zipName: zip.name };
const stored = { ...input, zip: new File(["xyz"], zip.name) };
const list = new File(["part\nA"], "quantities.csv");
const membership = (id = "studio") => Response.json({
  upload_mode: "standard", account_can_write: true, active_org_id: id, organizations: [{ org_id: id, org_role: "member", is_active: true }],
});
let sequence = 0;

// An isolated tab with a real workspace binding. Only storage, task UI and
// both network transports are doubles. Three bytes take the stored ZIP path.
async function tab(t: TestContext) {
  const window = Object.assign(new EventTarget(), { location: { origin: "https://app.test" } });
  Object.defineProperty(globalThis, "window", { configurable: true, value: window });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  const suffix = "?catalog=" + sequence++;
  const binding = new URL("../../../lib/workspace-binding.ts" + suffix, import.meta.url).href;
  const modules: Record<string, string> = {
    "@/lib/workspace-binding": binding,
    "@/lib/api-base": new URL("../../../lib/api-base.ts", import.meta.url).href,
    "@/lib/upload-limit": "data:text/javascript,export const STORED_CHECK_FROM_BYTES=3",
    "@/lib/api/part-upload": "data:text/javascript,export class PartUploadError extends Error{};export const cleared=[];export function forgetResume(key){cleared.push(key)};export let sent;export async function uploadPart(...args){sent=args;return {uploadId:'stored-id',resumeKey:'key'}}#" + suffix,
    "../work/work-bar": "data:text/javascript,export function pausedUploadKey(){};export function removeWork(){}",
  };
  const hooks = registerHooks({ resolve(name, ctx, next) {
    return next(modules[name] ?? name, ctx);
  } });
  let api: typeof import("./catalog-api.ts"), many: typeof import("./many-api.ts");
  try {
    api = await import("./catalog-api.ts" + suffix);
    many = await import("./many-api.ts" + suffix);
  } finally {
    hooks.deregister();
  }
  const { browserWorkspace, WORKSPACE_CHANGED } = await import(binding);
  let stops = 0;
  window.addEventListener(WORKSPACE_CHANGED, () => stops++);
  const calls: { path: string; headers: Headers; body?: BodyInit | null }[] = [];
  let reply = (path: string) => path === orgs ? membership() : Response.json({ ok: true });
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit = {}) => {
    calls.push({ path, headers: new Headers(init.headers), body: init.body });
    return reply(path);
  });
  const result = { status: 200, marked: false, pause: false, lost: false, code: "limit" };
  let finish!: () => void;
  class Xhr {
    headers = new Headers();
    path = "";
    upload = { onprogress: (_: unknown) => {} };
    get status() { return result.status; }
    get response() { return this.status === 200 ? { batch_id: "run" } : { detail: { code: result.code, message: "Check Batches." } }; }
    open(method: string, path: string) { assert.equal(method, "POST"); this.path = path; }
    setRequestHeader(k: string, v: string) { this.headers.append(k, v); }
    getResponseHeader(k: string) { return result.marked && k.toLowerCase() === "x-scalecad-workspace-changed" ? "1" : null; }
    onload() {}
    onerror() {}
    onabort() {}
    onloadend() {}
    abort() { this.onabort(); this.onloadend(); }
    send(body: FormData) {
      calls.push({ path: this.path, headers: this.headers, body });
      this.upload.onprogress({ lengthComputable: true, loaded: 1, total: 4 });
      finish = () => { if (result.lost) this.onerror(); else this.onload(); this.onloadend(); };
      if (!result.pause) finish();
    }
  }
  Object.defineProperty(globalThis, "XMLHttpRequest", { configurable: true, value: Xhr });
  t.after(() => Reflect.deleteProperty(globalThis, "XMLHttpRequest"));
  const storage = await import(modules["@/lib/api/part-upload"]);
  return { ...api, ...many, storage, browserWorkspace, calls, result, finish: () => finish(),
    bind: () => assert(browserWorkspace.bind(7, "studio")), stops: () => stops,
    respond: (fn: typeof reply) => { reply = fn; } };
}

function bound(h: Headers) {
  assert.equal(h.get("x-scalecad-account-id"), "7");
  assert.equal(h.get("x-scalecad-workspace-id"), "studio");
}

test("an unbound or unconfirmed tab cannot post a ZIP, a stored run or a parts list", async t => {
  const a = await tab(t);
  await assert.rejects(a.startCatalogRun(input));
  await assert.rejects(a.startCatalogRun(stored));
  await assert.rejects(a.checkPartsList(list, list.name));
  assert.equal(a.calls.length, 0);
  a.bind();
  a.respond(() => new Response(null, { status: 503 }));
  await assert.rejects(a.startCatalogRun(input), { code: "access_unconfirmed" });
  await assert.rejects(a.checkPartsList(list, list.name), { code: "access_unconfirmed" });
  await assert.rejects(a.startCatalogRun({ ...stored, list }), { code: "access_unconfirmed" });
  assert.deepEqual(a.calls.map(c => [c.path, c.body]), Array(3).fill([orgs, undefined]));
  assert.equal(a.stops(), 0);
});

test("list preview and ZIP submission each confirm membership and keep progress and original fields", async t => {
  const a = await tab(t);
  a.bind();
  assert((await a.checkPartsList(list, list.name)).ok);
  const progress: (number | null)[] = [];
  const run = await a.startCatalogRun({ ...input, list, quantity: 10, materialClass: "polymer" }, p => progress.push(p));
  assert.equal(run.batch_id, "run");
  assert.deepEqual(progress, [0.25]);
  assert.deepEqual(a.calls.map(c => c.path), [orgs, "/api/proxy/catalog-runs/parts-list", orgs, "/api/proxy/catalog-runs"]);
  for (const c of a.calls) bound(c.headers);
  assert.equal(a.calls[0].body, undefined);
  assert.equal(a.calls[2].body, undefined);
  const preview = a.calls[1].body as FormData, form = a.calls[3].body as FormData;
  assert.equal(await (preview.get("manifest") as File).text(), await list.text());
  assert.equal(await (form.get("manifest") as File).text(), await list.text());
  assert.equal(await (form.get("file") as File).text(), await zip.text());
  assert.equal(form.get("quantity"), "10");
  assert.equal(form.get("material_class"), "polymer");
});

test("a stored ZIP sends only its receipt, but a new manifest needs fresh confirmation", async t => {
  const a = await tab(t);
  a.bind();
  await a.startCatalogRun(stored);
  assert.equal(a.calls.length, 1);
  bound(a.calls[0].headers);
  assert.deepEqual([...(a.calls[0].body as FormData)], [["direct_upload_id", "stored-id"]]);
  a.respond(() => membership("other"));
  await assert.rejects(a.startCatalogRun({ ...stored, list }));
  assert.deepEqual(a.calls.map(c => c.path), ["/api/proxy/catalog-runs", orgs]);
  assert.equal(a.stops(), 1);
});

test("repacking a folder preserves upload identity and sends the actual catalog settings", async t => {
  const a = await tab(t);
  a.bind();
  const files = [{ name: "folder/a.stl", data: new Blob(["inert"]) }];
  const generated = await storedZip(files);
  const fixed = await storedZip(files, undefined, new Date(1980, 0, 1));
  assert.deepEqual(await generated.arrayBuffer(), await fixed.arrayBuffer());
  await a.startCatalogRun({ zip: generated, zipName: "folder.zip", list, quantity: 3, materialClass: "polymer" });
  const [file, , , purpose, job] = a.storage.sent;
  assert.equal(file.lastModified, 0);
  assert.equal(purpose, "batch_zip");
  assert.deepEqual(job, { kind: "catalog", manifest: list, quantity: 3, materialClass: "polymer" });
  await a.startCatalogRun(stored);
  assert.equal(a.storage.sent[0], stored.zip);
});

test("only a marked XHR conflict invalidates the tab and blocks later requests", async t => {
  const a = await tab(t);
  a.bind();
  a.result.status = 409;
  await assert.rejects(a.startCatalogRun(input), { status: 409, code: "limit" });
  assert.equal(a.stops(), 0);
  a.result.marked = true;
  await assert.rejects(a.startCatalogRun(input), changed);
  assert.equal(a.stops(), 1);
  const before = a.calls.length;
  await assert.rejects(a.startCatalogRun(input));
  await assert.rejects(a.recheckParts("run"), changed);
  assert.equal(a.calls.length, before);
});

test("an already attached catalog upload with different settings retires just that resume key", async t => {
  const a = await tab(t);
  a.bind();
  a.result.status = 409;
  await assert.rejects(a.startCatalogRun(stored), { code: "limit" });
  assert.deepEqual(a.storage.cleared, []);
  a.result.code = "batch_options_changed";
  await assert.rejects(a.startCatalogRun(stored), { code: "batch_options_changed", message: /Check Batches/ });
  assert.deepEqual(a.storage.cleared, ["key"]);
  assert.equal(a.stops(), 0);
  assert.equal(refusalTitle({ code: a.result.code, message: "" }), "This upload already has a job");
});

test("a late run response after an account switch cannot open the other board", async t => {
  const a = await tab(t);
  a.bind();
  a.result.pause = true;
  const pending = a.startCatalogRun(input);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(a.calls.at(-1)?.path, "/api/proxy/catalog-runs");
  assert.equal(a.browserWorkspace.bind(8, "studio"), false);
  a.finish();
  await assert.rejects(pending, changed);
});

test("a lost reply or an unverifiable replay sends the user to check recent runs before retrying", async t => {
  const a = await tab(t);
  a.bind();
  a.result.lost = true;
  await assert.rejects(a.startCatalogRun(input), { code: "BATCH_UPLOAD_UNCONFIRMED", message: /check Batches/i });
  assert.equal(refusalTitle({ code: "BATCH_UPLOAD_UNCONFIRMED", message: "" }), "Run creation isn’t confirmed");
});

test("bound board reads, downloads, makeability, rechecks and invitations stop on a changed workspace", async t => {
  const a = await tab(t);
  a.bind();
  await a.fetchBoard("run");
  await a.downloadBoardCsv("run");
  await a.fetchRollup();
  await a.recheckParts("run", ["item"]);
  await a.inviteToRun("run", "reader@example.test");
  assert.equal(a.calls.length, 5);
  for (const c of a.calls) bound(c.headers);
  assert.equal(a.calls[3].headers.get("content-type"), "application/json");
  a.respond(() => new Response(null, { status: 409, headers: { "x-scalecad-workspace-changed": "1" } }));
  await assert.rejects(a.fetchBoard("run"), changed);
  await assert.rejects(a.fetchRollup(), changed);
  await assert.rejects(a.inviteToRun("run", "reader@example.test"), changed);
  assert.equal(a.calls.length, 6);
});
