import { test } from "node:test";
import assert from "node:assert/strict";
import { printingCosts, availableTime, workshop, dragToFrame, turn, framePosition, costContext, quantityViews } from "./product-demo.ts";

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
  assert.deepEqual(
    quantityViews.map(({ units, unitCents, buyCents }) => [units, unitCents, buyCents, buyCents - unitCents]),
    [
      [100, 1437, 1589, 152],
      [1000, 1349, 1510, 161],
      [10000, 1242, 1414, 172],
    ],
  );
  const last = quantityViews.at(-1)!;
  assert.equal(last.units, 10000);
  assert.equal(last.unitCents, 1242);
  assert.equal(last.redesignCents, 366);
  assert.match(costContext(last), /requires a redesign and a switch from PLA to polypropylene/);
  assert.match(costContext(last), /3\.66/);
  assert.doesNotMatch(costContext(quantityViews[0]), /redesign/i);
});

test("estimated printer time is independent of the size check and limited to the displayed lot", () => {
  assert.deepEqual(workshop.housing, [95, 85, 28]);
  assert(workshop.housing.every((size, index) => size < workshop.printer[index]));
  assert.equal(workshop.units, 100);
  assert.equal(availableTime(80), "About 33 hours short.");
  assert.equal(availableTime(120), "About 7 hours left.");
  assert.equal(availableTime(113), "The run would use all available time.");
  assert.equal(availableTime(112), "About 1 hour short.");
});

test("only labor changes with quantity for this recorded PLA housing", () => {
  assert.deepEqual(printingCosts, { machine: 588, setup: 292, material: 90 });
  assert.deepEqual(quantityViews.map(row => row.laborCents), [467, 379, 272]);
  assert.deepEqual(quantityViews.map(row => [row.lowCents, row.highCents]), [
    [1177, 1697], [1096, 1603], [994, 1491],
  ]);
  for (const row of quantityViews) {
    const costs = Object.values(printingCosts).reduce((sum, value) => sum + value, row.laborCents);
    assert.equal(costs, row.unitCents);
    assert(row.lowCents < row.unitCents && row.unitCents < row.buyCents && row.buyCents < row.highCents);
    assert.doesNotMatch(costContext(row), /spreads the setup cost/);
  }
});
