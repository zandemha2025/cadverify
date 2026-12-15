import assert from "node:assert/strict";
import { test } from "node:test";
import { quotedDollars } from "./measurements.ts";

test("a recorded quote preserves digits that affect the order", () => {
  assert.equal(quotedDollars(1.0000001), "$1.0000001");
  assert.equal(quotedDollars(0.0000015), "$0.0000015");
  assert.equal(quotedDollars(1000.0001), "$1,000.0001");
  assert.equal(quotedDollars(6.2), "$6.20");
});

test("a rounded part of a lot is labeled as an approximation", () => {
  assert.equal(quotedDollars(1 / 3), "about $0.333333");
  assert.equal(quotedDollars(Number.NaN), "—");
});
