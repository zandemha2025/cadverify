import assert from "node:assert/strict";
import test from "node:test";
import { browserWorkspace } from "../../../lib/workspace-binding.ts";
import { workspaceFile } from "./workspace-file.ts";

test("private downloads preserve the server filename and discard a body that finishes after a workspace switch", async t => {
  Object.defineProperty(globalThis, "window", { configurable: true, value: new EventTarget() });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  const url = "/api/proxy/actuals/report.pdf";
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response("inert", {
    headers: { "content-disposition": 'attachment; filename="pilot-2026.pdf"' },
  }));
  await assert.rejects(workspaceFile(url, "pilot.pdf"));
  assert(browserWorkspace.bind(3, "shop"));
  await assert.rejects(workspaceFile("https://other.test/api/proxy/file", "pilot.pdf"));
  assert.equal(fetch.mock.callCount(), 0);
  const report = await workspaceFile(url, "pilot.pdf");
  assert.equal(report.name, "pilot-2026.pdf");
  assert.equal(await report.blob.text(), "inert");
  const headers = new Headers(fetch.mock.calls[0].arguments[1]?.headers);
  assert.equal(headers.get("x-scalecad-account-id"), "3");
  assert.equal(headers.get("x-scalecad-workspace-id"), "shop");
  fetch.mock.mockImplementationOnce(async () => Object.assign(new Response(), {
    blob: async () => { browserWorkspace.stop(); return new Blob(["stale"]); },
  }));
  await assert.rejects(workspaceFile("/api/proxy/designs/D/revisions/1/download.step", "part.step"));
  await assert.rejects(workspaceFile(url, "pilot.pdf"));
  assert.equal(fetch.mock.callCount(), 2);
});
