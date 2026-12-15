import assert from "node:assert/strict";
import test from "node:test";
import { recordCheck } from "../../scripts/enterprise/browser-check.mjs";

test("missing results and unawaited browser checks cannot earn a pass", () => {
  const checks = [];
  const rec = (name, ...args) => recordCheck(checks, name, ...args);
  const examples = [[], [undefined], [null], [false], [0], [""], [NaN], [Promise.resolve(false)], [() => false]];
  for (const args of examples) {
    assert.throws(() => rec("Approved", ...args), /Approved/);
    assert.deepEqual(checks.at(-1), ["Approved", false]);
  }
  assert.equal(checks.length, examples.length);
  for (const result of [true, "saved-id", 1]) rec("Matched", result);
  assert.deepEqual(checks.slice(-3), Array(3).fill(["Matched", true]));
});
