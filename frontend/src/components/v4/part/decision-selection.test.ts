import { test } from "node:test";
import assert from "node:assert/strict";
import type { CostEstimate, CostReport } from "@/lib/api";
import { chooseBody } from "./choice.ts";
import { choiceMethod, choiceTarget, choiceFigure } from "./choice-method.ts";
import { costSelection } from "./cost-selection.ts";
import { decisionEstimate, matchDecision, pricedDecisions } from "./decision-selection.ts";
import { buildMethods, priceAt, priceMeta, type DecideOption } from "./model.ts";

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

// Two ways to buy the same operation can share a process, grade and lot.
// Only the owner's machine has a full set of cost drivers in estimates.
function buyOrMake(outsidePrice = 19.73) {
  const mill = {
    ...row("cnc_3axis", "Aluminum", 10000, 27.84),
    lead_time: { low_days: 2, high_days: 3 }, confidence: { low_usd: 25.02, high_usd: 30.11 },
  } as CostEstimate;
  const route = { process: mill.process, material: mill.material };
  const outside = { ...route, same_process: true, unit_cost_usd: outsidePrice,
    low_usd: 14.21, high_usd: 30, lead_low_days: 7, lead_high_days: 10 };
  const own = { ...route, unit_cost_usd: mill.unit_cost_usd, lead_low_days: 2,
    lead_high_days: 3, low_usd: 25.02, high_usd: 30.11, machine: "Shop mill" };
  const recommendation = { ...route, unit_cost_usd: outsidePrice, lead_low_days: 7, lead_high_days: 10,
    dfm_ready: true, dfm_verdict: "pass", in_house: false, same_process_outside: true };
  const cost = { estimates: [mill], quantities: [10000], decision: {
    recommendation: { "10000": recommendation },
    options: { "10000": { pick: "outside", basis: "outside_cheaper", in_house: own, outside } },
  } } as CostReport;
  const methods = buildMethods({ cost, machines: [], validation: null });
  methods[0].inHouse = "Shop mill";
  const pick = { kind: "outside" as const, route };
  function compare() {
    const options = pricedDecisions(methods, cost, 10000, 1, [pick]);
    return { options, job: matchDecision(options, pick), own: matchDecision(options, { ...pick, kind: "inhouse" }) };
  }
  return { compare, cost, mill, methods, pick };
}

test("Decision uses the job shop price and delivery time without attaching our machine costs", () => {
  for (const unit of [19.73, 27.84]) {
    const { cost, mill, compare } = buyOrMake(unit);
    const { options, job, own } = compare();
    assert.equal(job?.cost, unit);
    assert.match(job!.sub, /job shop/i);
    assert.match(job!.sub, /7–10 days/);
    assert.equal(decisionEstimate(cost, job, 10000), null);
    assert.equal(own?.cost, 27.84);
    assert.equal(decisionEstimate(cost, own, 10000), mill);
    assert.equal(options.filter(o => o.kind === "outside").length, 1);
  }
});

test("Decision will not fill a held or contradictory job shop choice with the in-house price", () => {
  const { cost, compare, mill } = buyOrMake();
  cost.decision!.options!["10000"].outside!.unit_cost_usd = -1;
  assert.equal(compare().job, null);
  cost.decision!.options!["10000"].outside!.unit_cost_usd = 19.73;
  mill.route_complete = false;
  assert.equal(compare().job, null);
});

test("The Cost sheet identifies the in-house price separately from a recommended or saved job shop", () => {
  const { cost, compare, methods, pick, mill } = buyOrMake();
  const saved = compare().job!;
  for (const choice of [null, { ...pick.route, kind: saved.kind }]) {
    const selected = costSelection(methods, cost, 10000, null, choice);
    assert.equal(selected.estimate, mill);
    assert.equal(selected.recorded, null);
    assert.equal(selected.reason, "in-house estimate");
    assert.equal(selected.jobShop?.unit_cost_usd, 19.73);
  }
});

test("Make keeps the saved job shop price and lead apart from the owner's machine", () => {
  for (const unit of [19.7301, 27.84, 0.004]) {
    const { cost, methods, pick, mill } = buyOrMake(unit);
    const choice = { ...pick.route, kind: pick.kind, quantity: 10000, at: null };
    const shop = choiceMethod(methods[0], choice, cost, 10000);
    assert.equal(priceAt(shop, 10000), unit);
    assert.match(priceMeta(shop, 10000)!, /7–10 days/);
    assert.doesNotMatch(priceMeta(shop, 10000)!, /25\.02|30\.11|2–3 days/);
    assert.equal(shop.prices.has(10000), false);
    assert.equal(shop.inHouse, null);
    const target = choiceTarget(shop, 10000);
    assert.ok(target);
    assert.equal(target.unit_cost_usd, unit);
    assert.deepEqual(chooseBody(target, !!shop.inHouse), { ...pick.route, quantity: 10000, disposition: "outside" });
    assert.equal(choiceTarget(shop, 10), null);
    assert.equal(priceAt(shop, 10), null);
    const own = choiceMethod(methods[0], { ...choice, kind: "inhouse" }, cost, 10000);
    assert.equal(own.prices.get(10000), mill);
    assert.match(priceMeta(own, 10000)!, /2–3 days/);
    assert.equal(methods[0].prices.get(10000), mill);
  }
});

test("Make will not silently replace a disputed or missing shop quote with an owned price", () => {
  const { cost, methods, pick } = buyOrMake();
  const choice = { ...pick.route, kind: pick.kind, quantity: 10000, at: null };
  const pair = cost.decision!.options!["10000"];
  pair.outside!.unit_cost_usd = 12;
  for (const offer of [pair.outside, null]) {
    pair.outside = offer;
    const shop = choiceMethod(methods[0], choice, cost, 10000);
    assert.equal(priceAt(shop, 10000), null);
    assert.equal(priceMeta(shop, 10000), null);
    assert.equal(choiceTarget(shop, 10000), null);
  }
});

test("An owned-only price cannot become the earlier outside choice when the shop stops quoting", () => {
  const { methods, cost, pick, mill, compare } = buyOrMake();
  const pair = cost.decision!.options!["10000"];
  pair.pick = "in_house";
  pair.basis = "in_house_only";
  pair.outside = null;
  cost.decision!.recommendation["10000"] = {
    ...pair.in_house, dfm_ready: true, dfm_verdict: "pass", in_house: true,
  };
  const choice = { ...pick.route, kind: pick.kind, quantity: 100, at: null };
  const make = choiceMethod(methods[0], choice, cost, 10000);
  assert.equal(choiceTarget(make, 10000), null);
  assert.equal(priceAt(make, 10000), null);
  assert.equal(compare().job, null);
  assert.equal(compare().own?.cost, mill.unit_cost_usd);
  const selection = costSelection(methods, cost, 10000, null, choice);
  assert.equal(selection.estimate, mill);
  assert.equal(selection.recorded, null);
  assert.equal(selection.reason, "in-house estimate");
});

test("The second owned machine is never listed as a copy of a job shop", () => {
  const first = row("cnc_3axis", "6061", 100, 8);
  const second = row("cnc_5axis", "6061", 100, 12);
  const cost = { estimates: [first, second], quantities: [100], verification: {
    verdict: "makeable_in_house",
    per_route: Object.fromEntries([first, second].map(e =>
      [e.process, { verdict: "makeable_in_house", best_machine: e.process }])),
  } } as CostReport;
  const methods = buildMethods({ cost, validation: null, machines: [] });
  const outside = { kind: "outside" as const, route: second };
  const inside = { kind: "inhouse" as const, route: second };
  const options = pricedDecisions(methods, cost, 100, 2, [outside, inside]);
  assert.equal(matchDecision(options, outside), null);
  assert.equal(matchDecision(options, inside)?.cost, second.unit_cost_usd);
  assert.ok(options.some(o => o.kind === "outside" && o.off));
});

test("Make names the user's choice and says when it is unavailable at this order size", () => {
  const { cost, pick, methods } = buyOrMake(19.7301);
  const choice = { ...pick.route, kind: pick.kind, at: null, quantity: 100 };
  const figure = (q: number) => choiceFigure(choiceMethod(methods[0], choice, cost, q), choice, q);
  assert.equal(figure(10000).k, "Your choice at 10,000");
  assert.equal(figure(10000).v, "$19.7301");
  assert.match(figure(10000).s, /Aluminum · outside · 7–10 days/);
  assert.equal(figure(200).v, "Not priced");
  assert.match(figure(200).s, /outside/);
  const owned = { ...choice, kind: "inhouse" as const };
  const missing = choiceFigure(null, owned, 200);
  assert.equal(missing.v, "Not priced");
  assert.match(missing.s, /in-house/);
  assert.doesNotMatch(missing.s, /outside/);
});
