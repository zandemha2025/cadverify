import test from "node:test";
import assert from "node:assert/strict";
import { capabilityEmpty } from "./capability-empty.ts";

test("empty capability rankings distinguish missing prerequisites from evaluated results", () => {
  assert.equal(capabilityEmpty(0, 0, 0).action, "machines");
  assert.match(capabilityEmpty(0, 3, 0).title, /^Add your machines/);
  assert.match(capabilityEmpty(null, 3, 0).title, /not ready/);
  assert.equal(capabilityEmpty(null, 0, 0).action, null, "unavailable inventory must never offer the confirmed-empty shop action");
  assert.doesNotMatch(capabilityEmpty(null, 0, 0).title, /^Add your machines/);
  assert.match(capabilityEmpty(1, null, 0).title, /not ready/);
  assert.equal(capabilityEmpty(1, 0, 0).action, "check");
  assert.match(capabilityEmpty(1, 3, 0).title, /No single change.*evaluated part/);
  assert.match(capabilityEmpty(1, 3, 2).detail, /^2 parts need several changes/);
});
