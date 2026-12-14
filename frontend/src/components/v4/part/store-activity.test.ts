import assert from "node:assert/strict";
import test from "node:test";
import { beginLocalWork, switchBlockReason, trackLocalWork } from "./store-activity.ts";

test("switches wait for each in-tab upload or check, including overlap and retries", async () => {
  assert.equal(switchBlockReason(), null);
  const release = beginLocalWork();
  const pending = Promise.withResolvers<number>();
  const second = trackLocalWork(() => pending.promise);
  assert.match(switchBlockReason()!, /Wait for the check or upload/);
  release();
  release();
  assert.ok(switchBlockReason());
  pending.resolve(9);
  assert.equal(await second, 9);
  assert.equal(switchBlockReason(), null);
  await assert.rejects(trackLocalWork(async () => { throw new Error("upload interrupted"); }), /upload interrupted/);
  assert.equal(switchBlockReason(), null);
});
