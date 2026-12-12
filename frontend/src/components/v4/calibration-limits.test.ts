import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MIN_REAL_RECORDS, MIN_HELD_OUT } from "./calibration-limits.ts";

function limit(module: string, name: string) {
  const raw = readFileSync(new URL(`../../../../backend/src/costing/${module}.py`, import.meta.url), "utf8");
  const match = new RegExp("^" + name + "\\s*=\\s*(\\d+)\\s*$", "m").exec(raw);
  assert(match, "Expected " + name + " in costing/" + module + ".py");
  return Number(match[1]);
}

test("Setup and Actual costs use the same job minimum as the calibration store", () => {
  assert.equal(MIN_REAL_RECORDS, limit("calibration_store", "MIN_REAL_RECORDS"));
});

test("the per-method minimum follows the confidence calculation", () => {
  assert.equal(MIN_HELD_OUT, limit("confidence", "MIN_RESIDUALS"));
});
