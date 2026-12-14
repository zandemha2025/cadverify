/**
 * Run: node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test src/lib/api/part-upload-plan.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { RESUME_TTL_MS, backoffMs, freshRecord, partRange, partTarget, resumeKey, retryableStatus, type ResumeRecord } from "./part-upload-plan.ts";

test("resume identity includes the account, organization, purpose, content and file metadata", () => {
  const file = { name: "frame.step", type: "", size: 1_500_000_000, lastModified: 1700000000000 };
  const owner = { userId: 1, orgId: "A" };
  const digest = "a".repeat(64);
  const a = resumeKey(file, owner, "part", digest);
  assert.equal(a, resumeKey({ ...file }, { ...owner }, "part", digest));
  for (const change of [{ size: file.size + 1 }, { lastModified: file.lastModified + 1 }, { type: "model/step" }, { name: "B.step" }]) {
    assert.notEqual(a, resumeKey({ ...file, ...change }, owner, "part", digest));
  }
  assert.notEqual(a, resumeKey(file, { ...owner, userId: 2 }, "part", digest));
  assert.notEqual(a, resumeKey(file, { ...owner, orgId: "B" }, "part", digest));
  assert.notEqual(a, resumeKey(file, owner, "batch_zip", digest));
  assert.notEqual(a, resumeKey(file, owner, "part", "b".repeat(64)));
});

test("parts cover the file exactly, the last one short", () => {
  const size = 16 * 1024 * 1024;
  const total = 2 * size + 123;
  assert.deepEqual(partRange(1, size, total), [0, size]);
  assert.deepEqual(partRange(2, size, total), [size, 2 * size]);
  assert.deepEqual(partRange(3, size, total), [2 * size, total]);
});

test("accept only the current upload's relay path or signed object at the configured origin", () => {
  const relay = {
    uploadId: "01ABC", transport: "relay", apiBase: "/api/proxy", appOrigin: "https://site.test",
    storageOrigin: "https://objects.test", purpose: "part", filename: "FRAME.STEP.GZ", orgId: "A",
  } as const;
  const s3 = { ...relay, transport: "s3" } as const;
  const path = "/api/v1/uploads/01ABC/parts/3";
  const url = "https://objects.test/prefix/incoming/A/01ABC/part.step.gz?partNumber=3&uploadId=unit&X-Amz-Signature=unit";
  assert.equal(partTarget(path, 3, relay), "/api/proxy/uploads/01ABC/parts/3");
  assert.equal(partTarget(path, 2, relay), null);
  assert.equal(partTarget(path, 3, s3), null);
  assert.equal(partTarget(url, 3, relay), null);
  assert.equal(partTarget(url, 3, s3), url);
  for (const bad of [
    url.replace("https", "http"), url.replace("objects", "other"), url.replace("objects", "site"),
    url.replace("objects", "someone@objects"), url.replace("/A/", "/B/"), url.replace("01ABC", "01XYZ"),
    url.replace("part.step.gz", "batch.zip"), url.replace("partNumber=3", "partNumber=1"),
    url.replace("X-Amz-Signature", "missing"), url + "&uploadId=another", url + "#other",
  ]) assert.equal(partTarget(bad, 3, s3), null);
  const zip = url.replace("part.step.gz", "batch.zip").replace("X-Amz-Signature", "Signature");
  assert.equal(partTarget(zip, 3, { ...s3, purpose: "batch_zip", filename: "parts.zip" }), zip);
});

test("retries back off and only on errors worth retrying", () => {
  assert.equal(backoffMs(1, () => 0.5), 1000);
  assert.equal(backoffMs(4, () => 0.5), 8000);
  assert.equal(backoffMs(10, () => 0.5), 20_000);
  for (const s of [0, 408, 429, 500, 502, 503]) assert.equal(retryableStatus(s), true, String(s));
  for (const s of [400, 401, 404, 409, 413, 422]) assert.equal(retryableStatus(s), false, String(s));
});

test("a remembered upload is forgotten after a day", () => {
  const r: ResumeRecord = { key: "k", idem: "part-1", sha256: "a".repeat(64), uploadId: "U", name: "a.step", size: 1, savedAt: 0 };
  assert.equal(freshRecord(r, RESUME_TTL_MS - 1), r);
  assert.equal(freshRecord(r, RESUME_TTL_MS), null);
  assert.equal(freshRecord({ ...r, savedAt: 1 }, 0), null);
  assert.equal(freshRecord(r, RESUME_TTL_MS + 1), null);
});
