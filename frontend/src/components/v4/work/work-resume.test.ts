import assert from "node:assert/strict";
import test from "node:test";
import { pausedUpload, rememberedKeys, showWork } from "./work-resume.ts";
import { browserWorkspace } from "../../../lib/workspace-binding.ts";

test("restore only opaque server IDs from legacy work rows, never labels, URLs or tab-local activity", () => {
  const old = { key: "stored:job_1", label: "old-name.step", href: "/private", detail: "unrelated" };
  assert.deepEqual([...rememberedKeys([old, old, "catalog:run-2", { key: "check:3" }, "stored:old-name.step", null])], ["stored:job_1", "catalog:run-2"]);
  assert.equal(rememberedKeys({ bad: true }).size, 0);
});

test("paused file and catalog labels require a matching resumable upload in the current workspace", async (t) => {
  const active = { direct_upload_id: "upload_1", status: "initiated", purpose: "part", filename: "球面.step" };
  const fetchStatus = t.mock.method(globalThis, "fetch", async () => Response.json(active));
  assert.equal(await pausedUpload("../other"), null);
  assert.equal(await pausedUpload("upload_1"), null);
  assert.equal(fetchStatus.mock.callCount(), 0);
  assert(browserWorkspace.bind(5, "A"));
  assert.deepEqual(await pausedUpload("upload_1"), { name: "球面.step", batch: false });
  assert.equal(fetchStatus.mock.calls[0].arguments[0], "/api/proxy/uploads/upload_1");
  assert.equal(fetchStatus.mock.calls[0].arguments[1]?.cache, "no-store");
  const headers = new Headers(fetchStatus.mock.calls[0].arguments[1]?.headers);
  assert.equal(headers.get("x-scalecad-account-id"), "5");
  assert.equal(headers.get("x-scalecad-workspace-id"), "A");
  fetchStatus.mock.mockImplementationOnce(async () => Response.json({ ...active, status: "completed", purpose: "batch_zip", filename: "batch.zip" }));
  assert.deepEqual(await pausedUpload("upload_1"), { name: "batch.zip", batch: true });
  for (const patch of [{ status: "expired" }, { status: "consumed" }, { direct_upload_id: "upload_2" }, { filename: "" }, { purpose: "link" }]) {
    fetchStatus.mock.mockImplementationOnce(async () => Response.json({ ...active, ...patch }));
    assert.equal(await pausedUpload("upload_1"), null);
  }
  for (const status of [401, 403, 404, 503]) {
    fetchStatus.mock.mockImplementationOnce(async () => Response.json(active, { status }));
    assert.equal(await pausedUpload("upload_1"), null);
  }
  fetchStatus.mock.mockImplementationOnce(async () => { throw new Error("offline"); });
  assert.equal(await pausedUpload("upload_1"), null);
});

test("a completed price stays reachable while reading another price or the same part’s history", () => {
  const part = "/app/part/" + "4e".repeat(32);
  const href = part + "?record=price-A";
  for (const ids of [[], ["price-B"], [""], ["price-A", "price-A"], ["price-A", "price-B"]]) {
    assert.equal(showWork(href, part, ids), true, JSON.stringify(ids));
  }
  assert.equal(showWork(href, part, ["price-A"]), false);
  assert.equal(showWork(href, part + "/history", ["price-A"]), true);
  assert.equal(showWork(href, "/app", []), true);
  assert.equal(showWork(href, "/app/part/other", ["price-A"]), true);
  assert.equal(showWork("/app/many/1", "/app/many/1/items", []), false);
  assert.equal(showWork("/app/many/1", "/app/many/11", []), true);
  assert.equal(showWork("/app/check?job=abc", "/app/check", []), false);
});
