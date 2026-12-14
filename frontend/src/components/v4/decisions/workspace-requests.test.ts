import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import * as api from "../../../lib/api-base.ts";
import * as binding from "../../../lib/workspace-binding.ts";
import * as domain from "./domain.ts";

const modules = createRequire(import.meta.url);
const ts = modules("typescript");
const sources = ["data.ts", "components.tsx", "control-files.tsx"].map((fileName) =>
  ts.transpileModule(readFileSync(new URL(fileName, import.meta.url), "utf8"), {
    fileName,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText,
);

function page(account = 7, org = "one") {
  const calls: { url: URL; headers: Headers; init: RequestInit }[] = [];
  const files: string[] = [];
  const notices: string[] = [];
  let changes = 0;
  const replies: Response[] = [];
  const send = async (path: string, init: RequestInit = {}) => {
    calls.push({ url: new URL(path, "https://app.invalid"), headers: new Headers(init.headers), init });
    return replies.shift() ?? new Response(null, { status: 204 });
  };
  const tab = binding.workspaceBinding(() => changes++, send);
  const imports: Record<string, unknown> = {
    react: {
      useCallback: (fn: unknown) => fn, useRef: (current: unknown) => ({ current }), useEffect() {},
      useState: (v: unknown) => [v, (next: unknown) => { if (typeof next === "string" && next) notices.push(next); }],
    },
    "react/jsx-runtime": modules("react/jsx-runtime"),
    "@/lib/api-base": api,
    "@/lib/workspace-binding": { ...binding, browserWorkspace: tab, workspaceFetchRequired: tab.required },
    "@/components/ui/auth-provider": { useAuth: () => ({ user: { id: account } }) },
    "../shell": { useShell: () => ({ organization: { org_id: org } }) },
    "./domain": domain,
  };
  function load(source: string) {
    const exports = {};
    runInNewContext(source, {
      exports, require: (name: string) => imports[name] ?? {}, fetch: send, URLSearchParams, AbortSignal,
      URL: { createObjectURL: () => "blob:fixture", revokeObjectURL() {} },
      document: { createElement: () => ({ download: "", click() { files.push(this.download); } }) },
      window: { setTimeout: (fn: () => void) => fn() },
    });
    return exports;
  }
  const data = load(sources[0]) as typeof import("./data");
  imports["./data"] = data;
  const { DownloadFile } = load(sources[1]) as typeof import("./components");
  const { bytes } = load(sources[2]) as typeof import("./control-files");
  const requests = data.useRequests();
  function download(onAccessDenied?: () => void) {
    const view = DownloadFile({ path: "/decisions/source", label: "Save", onAccessDenied });
    return view.props.children[0].props.onClick() as Promise<void>;
  }
  return { ...requests, bytes, download, operation: data.useOperation, tab, calls, replies, files, notices, changes: () => changes };
}

test("reads, edits, vault uploads, CSV exports and source downloads retain both preconditions", async () => {
  const desk = page();
  desk.tab.bind(7, "one");
  desk.replies.push(Response.json({ count: 2 }));
  assert.equal((await desk.call<{ count: number }>("/decisions?limit=2")).count, 2);
  assert.equal(await desk.submit("/decisions", { version: 3 }), null);
  const body = new Blob(["fixture"]);
  await desk.call("/tenant-controls/objects", { method: "POST", body, headers: { "content-type": "application/octet-stream" } });
  desk.replies.push(new Response("csv"), new Response(body, { headers: { "content-disposition": 'attachment; filename="part.bin"' } }));
  const csv = await desk.bytes(desk.resource("/tenant-controls/audit/export?organization=one"), {
    method: "POST", headers: { "content-type": "application/json" }, body: '{"format":"csv"}',
  });
  assert.equal(await csv.text(), "csv");
  await desk.download();
  assert.deepEqual(desk.files, ["part.bin"]);
  assert.equal(desk.calls.length, 5);
  assert.equal(desk.calls[0].url.searchParams.get("limit"), "2");
  assert.equal(desk.calls[1].init.body, '{"version":3}');
  assert.equal(desk.calls[1].headers.get("content-type"), "application/json");
  assert.equal(desk.calls[2].init.body, body);
  assert.equal(desk.calls[2].headers.get("content-type"), "application/octet-stream");
  assert.equal(desk.calls[3].init.body, '{"format":"csv"}');
  for (const { headers, url, init } of desk.calls) {
    assert.deepEqual(url.searchParams.getAll("expected_organization"), ["one"]);
    assert.deepEqual(url.searchParams.getAll("expected_actor_id"), ["7"]);
    assert.equal(headers.get(binding.ACCOUNT_HEADER), "7");
    assert.equal(headers.get(binding.WORKSPACE_HEADER), "one");
    assert.equal(init.cache, "no-store");
    assert.equal(init.redirect, "error");
  }
});

test("an unconfirmed workspace sends nothing and an ordinary conflict or denied file leaves the tab usable", async () => {
  const desk = page();
  await assert.rejects(desk.submit("/decisions", {}), { status: 409 });
  await assert.rejects(desk.bytes(desk.resource("/tenant-controls/objects")), { status: 409 });
  await desk.download();
  assert.equal(desk.calls.length, 0);
  assert.deepEqual(desk.files, []);
  desk.tab.bind(7, "one");
  desk.replies.push(Response.json({ detail: "Review version 4" }, { status: 409 }), new Response(null, { status: 403 }));
  await assert.rejects(desk.submit("/decisions", {}), { status: 409, message: "Review version 4" });
  let denied = false;
  await desk.download(() => { denied = true; });
  assert(denied);
  desk.replies.push(new Response(null, { status: 409 }));
  await desk.download();
  assert.match(desk.notices.at(-1)!, /on hold/);
  assert.equal(desk.changes(), 0);
  assert.equal(await desk.submit("/decisions", { version: 4 }), null);
});

test("a session switch on any decision request stops retries until Home reopens in the current workspace", async () => {
  for (const route of ["save", "vault", "download"]) {
    const desk = page();
    desk.tab.bind(7, "one");
    desk.replies.push(Response.json({ detail: "private" }, { status: 409, headers: { "x-scalecad-workspace-changed": "1" } }));
    if (route === "save") await assert.rejects(desk.submit("/decisions", {}), /Reopen Home/);
    if (route === "vault") await assert.rejects(desk.bytes(desk.resource("/tenant-controls/objects")), /Reopen Home/);
    if (route === "download") await desk.download();
    assert.equal(desk.changes(), 1);
    await assert.rejects(desk.call("/decisions"), { status: 409 });
    await desk.download();
    assert.match(desk.notices.at(-1)!, /Reopen Home/);
    assert.equal(desk.calls.length, 1);
    assert.deepEqual(desk.files, []);
    const fresh = page(8, "two");
    fresh.tab.bind(8, "two");
    assert.equal(await fresh.submit("/decisions", {}), null);
    assert.equal(fresh.calls[0].headers.get(binding.WORKSPACE_HEADER), "two");
    assert.equal(fresh.calls[0].headers.get(binding.ACCOUNT_HEADER), "8");
  }
});

test("a late body cannot reveal a previous workspace's result or start a download", async () => {
  for (const route of ["read", "vault", "denied", "download"]) {
    const desk = page();
    desk.tab.bind(7, "one");
    const response = new Response(null, { status: route === "denied" ? 403 : 200 });
    response.blob = async () => { desk.tab.bind(8, "one"); return new Blob(["private"]); };
    response.json = async () => { desk.tab.bind(7, "two"); return { private: true }; };
    desk.replies.push(response);
    if (route === "read") await assert.rejects(desk.call("/decisions"), { status: 409 });
    if (route === "vault" || route === "denied")
      await assert.rejects(desk.bytes(desk.resource("/tenant-controls/objects")), { status: 409 });
    if (route === "download") await desk.download();
    assert.equal(desk.changes(), 1);
    assert.deepEqual(desk.files, []);
  }
});

test("a switch during digest verification also cancels the download callback", async () => {
  const desk = page();
  desk.tab.bind(7, "one");
  let downloaded = false;
  await desk.operation().run(async () => {
    const file = await desk.bytes(desk.resource("/tenant-controls/objects/file"));
    desk.tab.bind(7, "two");
    return file;
  }, () => { downloaded = true; });
  assert.equal(desk.changes(), 1);
  assert.equal(downloaded, false);
});
