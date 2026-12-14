import { test } from "node:test";
import assert from "node:assert/strict";
import { openedSavedResult, reportDirectResult } from "./activation.ts";

test("only an opened, completed and saved check of a real part counts", () => {
  const events: unknown[][] = [];
  const observe = openedSavedResult((...args) => events.push(args));
  const saved = { id: "private-id", url: "/private" };
  const check = { status: "done", sample: false, name: "private.step",
    result: { validation: {}, cost: { saved, total: 92 }, validationError: null, costError: null } };
  for (const attempt of [
    ...["running", "stopped", "failed", "assembly"].map(status => ({ ...check, status })),
    { ...check, sample: true },
    { ...check, costRetrying: true },
    { ...check, result: null },
    { ...check, result: { ...check.result, costError: "private failure" } },
    { ...check, result: { ...check.result, validation: null } },
    { ...check, result: { ...check.result, validationError: "some problem" } },
    { ...check, result: { ...check.result, cost: { saved: undefined } } },
    { ...check, result: { ...check.result, cost: { saved: { id: "" } } } },
  ]) observe(attempt);
  assert.equal(events.length, 0);
  observe(check);
  observe({ ...check });
  assert.deepEqual(events, [["saved_part_result_opened"]]);
  observe({ ...check, result: { ...check.result, cost: { saved: { id: "another-private-id" } } } });
  assert.equal(events.length, 2);
  assert(!JSON.stringify(events).includes("private"));
});

test("a direct estimate is ready before it is opened and a failed price is a separate outcome", () => {
  const events: unknown[][] = [];
  const send = (...args: unknown[]) => events.push(args);
  const result = { validation: {}, cost: { saved: { id: "fixture-private" } }, validationError: null, costError: null };
  const done = { status: "done", sample: false, result };
  const start = { ...done, status: "running", result: null };
  for (const next of [start, { ...done, sample: true }, { ...done, status: "running" },
    { ...done, result: { ...result, validation: null, validationError: "already reported" } }]) {
    reportDirectResult(start, next, send);
  }
  assert.deepEqual(events, []);
  const failed = { ...done, result: { ...result, cost: null, costError: "fixture-private" } };
  reportDirectResult(start, failed, send);
  reportDirectResult(failed, { ...failed }, send);
  assert.deepEqual(events, [["check_failed", { tool: "cost", error_code: "estimate_unavailable" }]]);
  const retry = { ...failed, costRetrying: true };
  reportDirectResult(failed, retry, send);
  reportDirectResult(retry, done, send);
  reportDirectResult(done, { ...done, result: { ...result } }, send);
  assert.deepEqual(events.slice(1), [["saved_part_result_ready"]]);
  assert(!JSON.stringify(events).includes("fixture-private"));
});

test("a price without a saved record, invalid geometry and a failed retry never count as saved", () => {
  const send = (event: string) => events.push(event);
  const events: string[] = [];
  const start = { sample: false, status: "running", result: null };
  const result = { validation: {}, cost: {}, validationError: null, costError: null };
  const direct = { sample: false, status: "done", result };
  reportDirectResult(start, direct, send);
  reportDirectResult(start, { ...direct, status: "stopped", result: { ...result, cost: null } }, send);
  const old = { ...result, cost: { saved: { id: "prior" } } };
  reportDirectResult({ ...direct, result: old, costRetrying: true },
    { ...direct, result: { ...old, costError: "failed" } }, send);
  assert.deepEqual(events, ["check_failed", "check_failed", "check_failed"]);
});
