import { test } from "node:test";
import assert from "node:assert/strict";
import type { CostEstimate, CostReport } from "@/lib/api";
import { decisionEstimate, matchDecision, pricedDecisions } from "./decision-selection.ts";
import { buildMethods, type DecideOption } from "./model.ts";

function row(process: string, material: string, quantity: number, unit_cost_usd: number) {
  return { process, material, quantity, unit_cost_usd, dfm_ready: true, dfm_verdict: "pass" } as CostEstimate;
}

const pp = row("cnc_3axis", "PP", 10, 15);
const pa = row("cnc_3axis", "PA12", 10, 17);
const selected = { kind: "outside" as const, route: pp };
const rows = [row("mjf", "PP", 10, 10), pp, pa, row("mjf", "PP", 100, 8), row("cnc_3axis", "PP", 100, 6)];

function at(quantity: number, estimates = rows, route = selected) {
  const cost = { estimates, quantities: [10, 100] } as CostReport;
  const methods = buildMethods({ cost, machines: [], validation: null });
  const options = pricedDecisions(methods, cost, quantity, 0, [route]);
  const option = matchDecision(options, route);
  return { cost, option, options, estimate: decisionEstimate(cost, option, quantity) };
}

test("Decision follows the selected process when the two outside prices change rank", () => {
  const ten = at(10);
  const hundred = at(100);
  assert.equal(ten.option?.id, "outside-1");
  assert.equal(ten.estimate, pp);
  assert.equal(hundred.option?.id, "outside-0");
  assert.equal(hundred.estimate, rows[4]);
  assert.equal(hundred.option?.cost, 6);
  assert.equal(decisionEstimate(ten.cost, ten.option, 100), null);
});

test("Decision keeps a chosen grade and never substitutes the cheaper one when it disappears", () => {
  const target = { ...selected, route: pa };
  const ten = at(10, rows, target);
  assert.equal(ten.option?.cost, 17);
  assert.equal(ten.estimate, pa);
  assert.equal(matchDecision(ten.options, selected)?.cost, 15);
  assert.equal(at(100, rows, target).option, null);
  assert.equal(at(100, rows, target).estimate, null);
});

test("An eligible selection remains available when it moves below the first two comparisons", () => {
  const { option, estimate } = at(10, [...rows, row("fdm", "PLA", 10, 1)]);
  assert.equal(option?.route?.process, "cnc_3axis");
  assert.equal(estimate, pp);
});

test("A missing, unpriced, unfinished, blocked or duplicated grade cannot borrow evidence", () => {
  for (const change of [{ finish_machining_excluded: true }, { dfm_verdict: "fail" }, { dfm_ready: false }]) {
    const modified = { ...pa, ...change } as CostEstimate;
    assert.equal(at(10, [pp, modified], { ...selected, route: pa }).estimate, null);
  }
  assert.equal(at(10, [pp, pa, { ...pa }], { ...selected, route: pa }).estimate, null);
  const { cost, option } = at(10);
  assert.ok(option);
  assert.equal(decisionEstimate(cost, { ...option, cost: 42 }, 10), null);
  assert.equal(decisionEstimate(cost, { ...option, off: true }, 10), null);
});

test("Supplier, acquisition and redesign decisions have no modeled price evidence", () => {
  const { cost, option } = at(10);
  assert.ok(option);
  for (const kind of ["supplier", "acquire", "redesign"] as const) {
    const alternative: DecideOption = { ...option, kind, route: kind === "supplier" ? null : option.route };
    assert.equal(decisionEstimate(cost, alternative, 10), null);
  }
  assert.equal(matchDecision([option], { ...selected, kind: "inhouse" }), null);
});

test("Sparse records never offer a failed or ambiguous option as ready to make", () => {
  for (const change of [{ dfm_verdict: "fail" }, { dfm_ready: false }]) {
    const invalid = { ...pp, ...change } as CostEstimate;
    const { option, options } = at(10, [invalid]);
    assert.equal(option, null);
    assert.ok(options.every(o => o.kind !== "outside" || o.off));
    const methods = buildMethods({ cost: { estimates: [invalid] } as CostReport, validation: null, machines: [] });
    assert.equal(methods[0].verdict, "bad");
  }
  const duplicates = at(10, [pp, { ...pp, unit_cost_usd: 14 }]);
  assert.equal(duplicates.option, null);
  assert.equal(duplicates.estimate, null);
  assert.ok(duplicates.options.every(o => o.kind !== "outside" || o.off));
  const eligible = at(10, [pp, { ...pp }, pa], { ...selected, route: pa });
  assert.equal(eligible.option?.cost, 17);
  assert.equal(eligible.options.filter(o => o.kind === "outside" && !o.off).length, 1);
});

test("a redesign keeps its conditional tooling cost without offering it as a ready part", () => {
  const blocked = { ...row("injection_molding", "PP", 100, 2), dfm_ready: false, dfm_verdict: "fail" } as CostEstimate;
  const cost = {
    estimates: [blocked], quantities: [100],
    decision: { tooling_process: blocked.process, tooling_dfm_ready: false },
  } as CostReport;
  const methods = buildMethods({ cost, machines: [], validation: null });
  const options = pricedDecisions(methods, cost, 100, 0, []);
  const redesign = options.find(o => o.kind === "redesign")!;
  assert.match(redesign.sub, /\$2\.00 each at 100/);
  assert.equal(redesign.route?.material, "PP");
  assert.equal(decisionEstimate(cost, redesign, 100), null);
  assert.ok(options.every(o => o.kind === "redesign" || o.off));
});
