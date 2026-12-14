import { test } from "node:test";
import assert from "node:assert/strict";
import { dragToFrame, turn, framePosition, costContext, processQuote, quantityViews } from "./product-demo.ts";

test("a turn is reversible across both ends of the rotation", () => {
  assert.equal(turn(35, 1), 0);
  assert.equal(turn(0, -1), 35);
  assert.equal(turn(0, 0), 0);
  for (let from = 0; from < 36; from++) {
    assert.equal(turn(turn(from, 19), -19), from);
    assert.equal(turn(from, 360), from);
  }
  assert.equal(new Set(Array.from({ length: 36 }, (_, i) => framePosition(i))).size, 36);
  assert.equal(framePosition(0), "0% 0%");
  assert.equal(framePosition(35), "100% 100%");
});

test("touch and mouse rotation can reach every position without breaking vertical scrolling", () => {
  assert.equal(dragToFrame(5, 170, 340), 23);
  assert.equal(dragToFrame(0, -60, 360), 6);
  assert.equal(dragToFrame(0, -1, 360), 0);
  assert.equal(dragToFrame(8, 1, 0), 8);
  assert.equal(dragToFrame(8, Infinity, 100), 8);
});

test("demo costs compare one process on the same design and identify a conditional alternative", () => {
  assert.equal(processQuote.make, 1437);
  assert.equal(processQuote.buy, 1589);
  assert.equal(quantityViews.find(v => v.units === 100)?.unitCents, processQuote.make);
  const last = quantityViews.at(-1)!;
  assert.equal(last.units, 10000);
  assert.equal(last.unitCents, 1242);
  assert.equal(last.redesignCents, 366);
  assert.match(costContext(last), /redesign/i);
  assert.match(costContext(last), /3\.66/);
  assert.doesNotMatch(costContext(quantityViews[0]), /redesign/i);
});
