import { test } from "node:test";
import assert from "node:assert/strict";
import { openedSavedResult } from "./activation.ts";

test("only an opened, completed and saved check of a real part counts", () => {
  const events: unknown[][] = [];
  const observe = openedSavedResult((...args) => events.push(args));
  const saved = { id: "private-id", url: "/private" };
  const check = { status: "done", sample: false, name: "private.step",
    result: { validation: {}, cost: { saved, total: 92 }, validationError: null, costError: null } };
  for (const attempt of [
    ...["running", "stopped", "failed", "assembly"].map(status => ({ ...check, status })),
    { ...check, sample: true },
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
