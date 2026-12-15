import assert from "node:assert/strict";
import test from "node:test";
import type { CostEstimate } from "../../lib/api";
import { inputMismatch } from "../../lib/cost-lines.ts";
import { money as homePrice } from "./home/words.ts";
import { usd as sharedPrice } from "./home/supplier-view.ts";
import { money as recordPrice } from "./records/words.ts";
import { money as breakdownPrice, signedMoney } from "./workbench/words.ts";
import { biggestTypicalNote, costLines as partLines, money as partPrice } from "./part/model.ts";
import { costLines as savedLines } from "./records/facts.ts";
import { lineRows, sumCheck } from "./workbench/derive.ts";

function estimate(unit: number, lines: Record<string, number>) {
  return {
    process: "fdm", material: "PLA", quantity: 100_000, unit_cost_usd: unit, line_items: lines, drivers: [],
  } as unknown as CostEstimate;
}

test("the part, saved record and breakdown agree on a 1.49-cent price", () => {
  const e = estimate(0.0149, { labor: 0.0109, machine: 0.004, tooling: 0 });
  assert.deepEqual(partLines(e).map(l => l.value), [0.0109, 0.004]);
  assert.deepEqual(savedLines(e).map(l => l.usd), [0.0109, 0.004]);
  assert.deepEqual(lineRows(e).map(l => l.v), [0.0109, 0.004]);
  assert.deepEqual(sumCheck(e), { sum: 0.0149, coherent: true, note: null });
});

test("two half steps reconcile to the unit across all three views", () => {
  const e = estimate(0.0025, { labor: 0.00125, machine: 0.00125 });
  const expected = [0.0013, 0.0013, -0.0001];
  assert.deepEqual(partLines(e).map(l => l.value), expected);
  assert.deepEqual(savedLines(e).map(l => l.usd), expected);
  assert.deepEqual(lineRows(e).map(l => l.v), expected);
  assert.equal(sumCheck(e).sum, 0.0025);
  assert.match(sumCheck(e).note ?? "", /0\.0025/);
});

test("a whole missing step is not rounding if the inputs were already exact", () => {
  for (const [unit, value] of [[0.0149, 0.0148], [0.01, 0.02]]) {
    const e = estimate(unit, { labor: value });
    assert.equal(sumCheck(e).coherent, false);
    assert.equal(sumCheck(e).sum, value);
    assert.ok(!lineRows(e).some(l => l.rounding));
  }
});

test("a unit price survives the part, account, record, breakdown and shared copy", () => {
  for (const format of [partPrice, homePrice, recordPrice, breakdownPrice, sharedPrice]) {
    assert.equal(format(0.004), "$0.004");
    assert.equal(format(0.0149), "$0.0149");
    assert.equal(format(1.021), "$1.021");
    assert.equal(format(1), "$1.00");
    assert.equal(format(1105.5), "$1,105.50");
  }
  assert.equal(signedMoney(-0.0001), "−$0.0001");
  assert.equal(recordPrice(1105.5, 0), "$1,106");
  assert.equal(partPrice(null), "—");
});

test("a partial set of costs cannot support a claim about the share of a price", () => {
  const e = estimate(0.0149, { labor: 0.004 });
  assert.equal(biggestTypicalNote(e, "in-house"), null);
  assert.ok(biggestTypicalNote(estimate(0.0149, { labor: 0.0149 }), "in-house"));
});

test("a mismatched input total gets the same explanation as the breakdown", () => {
  for (const e of [estimate(0.0149, { labor: 0.004 }), estimate(10, { labor: 0 }), estimate(1, { tooling: 4 })]) {
    const warning = inputMismatch(e);
    assert.ok(warning);
    assert.match(warning, /Check the difference/);
    assert.equal(warning, sumCheck(e).note);
  }
  assert.equal(inputMismatch(estimate(0.0025, { labor: 0.00125, machine: 0.00125 })), null);
  assert.equal(inputMismatch(estimate(0.01, { labor: 0.0099 })), null);
  assert.equal(inputMismatch(estimate(5, {})), null);
  assert.equal(inputMismatch(null), null);
});

test("a fourfold shop reduction keeps a tiny part above zero in every breakdown", () => {
  const e = estimate(.000025, { machine: .0001, your_actuals: -.000075 });
  const expected = [.0001, -.000075];
  assert.deepEqual(partLines(e).map(l => l.value), expected);
  assert.deepEqual(savedLines(e).map(l => l.usd), expected);
  assert.deepEqual(lineRows(e).map(l => l.v), expected);
  assert.deepEqual(sumCheck(e), { sum: .000025, coherent: true, note: null });
  assert.equal(partPrice(e.unit_cost_usd), "$0.000025");
  assert.equal(signedMoney(-.000075), "−$0.000075");
  assert.equal(sumCheck(estimate(.000026, e.line_items)).coherent, false);
});
