import test from "node:test";
import assert from "node:assert/strict";
import { chooseBody, decisionBody, earlierChoiceFrom, enginePick, followed, isChosen, isRecordedOption, pairAt, pickWhy, recordedChoice, sideLine } from "./choice.ts";
import type { CostDecisionGovernance } from "@/lib/api";
import type { DecideOption } from "./model.ts";

type AnyObj = Record<string, unknown>;

// Numbers from the engine for the 60×40×30 mm PLA bracket on a Bambu Lab X1C (qty 100 and 1000).
const inside100 = { process: "fdm", material: "PLA", unit_cost_usd: 15.66, low_usd: 9.4, high_usd: 21.92, lead_low_days: 4.9, lead_high_days: 9.1, machine: "Bambu Lab X1C", machine_count: 1 };
const outside100 = { process: "mjf", material: "PP (Polypropylene)", unit_cost_usd: 12.16, low_usd: 7.3, high_usd: 17.02, lead_low_days: 5.6, lead_high_days: 10.4 };
const inside1000 = { ...inside100, unit_cost_usd: 15.58, low_usd: 9.35, high_usd: 21.81, lead_low_days: 42.7, lead_high_days: 79.3 };
const outside1000 = { ...outside100, unit_cost_usd: 12.07, lead_low_days: 7, lead_high_days: 13 };

function report(extra: AnyObj = {}, estimates: AnyObj[] = []): never {
  return {
    quantities: [100, 1000],
    estimates,
    decision: {
      make_now_process: "fdm",
      make_now_material: "PLA",
      tooling_process: null,
      tooling_dfm_ready: true,
      crossover_qty: null,
      recommendation: {
        "100": { process: "fdm", material: "PLA", unit_cost_usd: 15.66, dfm_ready: true, dfm_verdict: "issues", lead_low_days: 4.9, lead_high_days: 9.1, in_house: true, basis: "tie", machine: "Bambu Lab X1C" },
        "1000": { process: "mjf", material: "PP (Polypropylene)", unit_cost_usd: 12.07, dfm_ready: true, dfm_verdict: "issues", lead_low_days: 7, lead_high_days: 13, in_house: false, basis: "outside_sooner" },
      },
      if_redesigned: {},
      note: "",
      options: {
        "100": { in_house: inside100, outside: outside100, pick: "in_house", basis: "tie" },
        "1000": { in_house: inside1000, outside: outside1000, pick: "outside", basis: "outside_sooner" },
      },
      rule: "A machine you own that clears every check is recommended unless …",
      ...extra,
    },
  } as never;
}

test("the quoted sides and the reason use the same unit prices as the catalog", () => {
  const inside = { ...inside100, unit_cost_usd: 0.004, low_usd: 0.003, high_usd: 0.005 };
  const outside = { ...outside100, unit_cost_usd: 0.025 };
  assert.match(sideLine(inside), /\$0\.004 each/);
  assert.match(sideLine(outside), /\$0\.025 each/);
  const why = pickWhy({ in_house: inside, outside, pick: "in_house", basis: "in_house_cheapest" } as never, 100000);
  assert.match(why, /\$0\.004 each, \$0\.021 less/);
});

test("ScaleCAD's pick follows the engine's in-house rule, with both sides kept", () => {
  const r = report();
  assert.deepEqual(enginePick(r, 100), { process: "fdm", material: "PLA", inHouse: true, machine: "Bambu Lab X1C", basis: "tie" });
  assert.equal(enginePick(r, 1000)?.inHouse, false);
  assert.equal(pairAt(r, 100)?.outside?.process, "mjf");
  assert.equal(pairAt(r, 5), null);
  assert.equal(pairAt({ decision: { recommendation: {} } } as never, 100), null);
});

test("an incomplete route invalidates the comparison and any pick that uses it", () => {
  const inside = { ...inside100, quantity: 100, route_complete: true };
  const outside = { ...outside100, quantity: 100, route_complete: true };
  const r = report({}, [inside, outside]);
  assert.equal(pairAt(r, 100)?.outside?.unit_cost_usd, 12.16);
  outside.route_complete = false;
  assert.equal(pairAt(r, 100), null);
  assert.equal(enginePick(r, 100)?.process, "fdm");
  inside.route_complete = false;
  assert.equal(enginePick(r, 100), null);
  assert.equal(followed(r, 100, null), null);
});

test("a job shop running your process can win without becoming your machine estimate", () => {
  const grade = { process: inside100.process, material: inside100.material };
  const outside = { ...outside100, ...grade, unit_cost_usd: 11, same_process: true };
  const cost = (unit_cost_usd: number) => report({
    recommendation: { 100: { ...grade, unit_cost_usd, in_house: false, same_process_outside: true } },
    options: { 100: { in_house: inside100, outside, pick: "outside", basis: "outside_cheaper" } },
  }, [{ ...inside100, quantity: 100 }]);
  assert.equal(enginePick(cost(11), 100)?.inHouse, false);
  assert.equal(pairAt(cost(11), 100)?.outside?.unit_cost_usd, 11);
  assert.equal(enginePick(cost(10), 100), null);
  assert.equal(pairAt(cost(10), 100), null);
});

test("a small model tie names the one-cent limit and keeps both unit prices", () => {
  const why = pickWhy({ in_house: { ...inside100, unit_cost_usd: 0.015 }, outside: { ...outside100, unit_cost_usd: 0.025 },
    pick: "in_house", basis: "tie" } as never, 100);
  assert.match(why, /\$0\.015 each, within one cent .* outside at \$0\.025/);
});

test("a saved pick never claims a discount or tie that the displayed prices contradict", () => {
  for (const [basis, machine, shop] of [
    ["in_house_cheapest", 12, 10], ["outside_cheaper", 8, 10], ["outside_sooner", 8, 10],
    ["tie", 8, 10], ["in_house_cheapest", 10, 10], ["outside_cheaper", 10.1, 10],
  ] as const) {
    const pair = {
      pick: basis.startsWith("outside") ? "outside" as const : "in_house" as const,
      basis, in_house: { ...inside100, unit_cost_usd: machine }, outside: { ...outside100, unit_cost_usd: shop },
    };
    const reason = pickWhy(pair, 100);
    assert.match(reason, /Review the saved pick/);
    assert.ok(reason.includes(`$${machine.toFixed(2)} each`));
    assert.match(reason, /outside at \$10\.00 each/);
    assert.doesNotMatch(reason, /cheaper|less|within|no saving/);
  }
});

test("an earlier delivery can explain an outside pick within the tie margin", () => {
  const why = pickWhy({ pick: "outside", basis: "outside_sooner",
    in_house: inside1000, outside: { ...outside1000, unit_cost_usd: 15.57 } }, 1000);
  assert.match(why, /cheaper .* and sooner/);
});

test("the reason restates the engine's numbers", () => {
  const r = report();
  // op-07: a tie is said with its tolerance; a cheaper outside route is never "made on your machine".
  const tie = pickWhy({ in_house: inside100, outside: { ...outside100, unit_cost_usd: 15.5 }, pick: "in_house", basis: "tie" } as never, 100);
  assert.match(tie, /^Either: no saving\. Made on your Bambu Lab X1C at \$15\.66 each, within 2% of .+ outside at \$15\.50; your machine stays the pick\.$/);
  const lower = pickWhy({ in_house: inside100, outside: outside100, pick: "outside", basis: "outside_cheaper" } as never, 100);
  assert.match(lower, /costs \$3\.50 less \(22%\) than your Bambu Lab X1C at \$15\.66 \(\$9\.40–\$21\.92\)/);
  const sooner = pickWhy(pairAt(r, 1000)!, 1000);
  assert.match(sooner, /cheaper \(\$12\.07 against \$15\.58\) and sooner/);
  assert.match(sooner, /7–13 days against 43–79 days/);
  const cheaper = pickWhy({ in_house: inside100, outside: { ...outside100, unit_cost_usd: 5 }, pick: "outside", basis: "outside_cheaper" } as never, 100);
  assert.match(cheaper, /costs \$10\.66 less/);
  assert.match(pickWhy({ in_house: inside100, outside: null, pick: "in_house", basis: "in_house_only" } as never, 100), /No outside process is priced/);
});

test("your choice is the record's Make in-house / Make outside outcome, and the page follows it", () => {
  const r = report();
  assert.equal(recordedChoice(null), null);
  assert.equal(recordedChoice({ user_disposition: "acquire", disposition_basis: { process: "injection_molding", material: "PP (Molded)", quantity: 1000 } } as never), null);
  assert.equal(recordedChoice({ user_disposition: "outside", disposition_basis: null } as never), null);
  const choice = recordedChoice({ user_disposition: "outside", disposition_basis: { process: "sls", material: "PA12 (Nylon 12)", quantity: 100 }, disposition_updated_at: "2026-10-21T22:00:00Z" } as never);
  assert.deepEqual(choice, { process: "sls", material: "PA12 (Nylon 12)", quantity: 100, kind: "outside", at: "2026-10-21T22:00:00Z" });
  assert.deepEqual(followed(r, 1000, choice), { process: "sls", by: "you" });
  assert.deepEqual(followed(r, 1000, null), { process: "mjf", by: "scalecad" });
  assert.equal(isChosen(choice, "sls"), true);
  assert.equal(isChosen(choice, "fdm"), false);
});

test("Make it this way records in-house only on a machine of yours that clears it", () => {
  const e = { process: "fdm", material: "PLA", quantity: 100 };
  assert.deepEqual(chooseBody(e, true), { disposition: "inhouse", process: "fdm", material: "PLA", quantity: 100 });
  assert.equal(chooseBody({ ...e, process: "mjf", material: "PP (Polypropylene)" }, false).disposition, "outside");
});

test("recorded state requires the exact outcome, process, material and quantity", () => {
  const route = { process: "fdm", material: "PLA", quantity: 100 };
  const option: DecideOption = { id: "outside-0", kind: "outside", label: "Make outside", sub: "", cost: 15.66, off: false, route };
  const gov: CostDecisionGovernance = { user_disposition: "outside", disposition_basis: route, approval_status: "approved" };
  assert.equal(isRecordedOption(gov, option, 100), true);
  assert.equal(isRecordedOption(gov, { ...option, kind: "inhouse" }, 100), false);
  assert.equal(isRecordedOption(gov, { ...option, route: { ...route, process: "mjf" } }, 100), false);
  assert.equal(isRecordedOption(gov, { ...option, route: { ...route, material: "ABS" } }, 100), false);
  assert.equal(isRecordedOption(gov, { ...option, route: { ...route, quantity: 1000 } }, 1000), false);
  assert.equal(isRecordedOption(gov, option, 1000), false);
  assert.equal(isRecordedOption(gov, { ...option, route: null }, 100), false);
  assert.equal(isRecordedOption(gov, null, 100), false);
  for (const basis of [null, { process: "fdm" }, { ...route, material: "" }, { ...route, quantity: undefined }]) {
    const legacy = { ...gov, disposition_basis: basis } as CostDecisionGovernance;
    assert.equal(isRecordedOption(legacy, option, 100), false, "legacy or incomplete basis never asserts recorded");
    assert.equal(recordedChoice(legacy), null);
  }
  for (const kind of ["acquire", "redesign"] as const) {
    assert.equal(isRecordedOption({ ...gov, user_disposition: kind }, { ...option, kind }, 100), true);
    assert.equal(isRecordedOption({ ...gov, user_disposition: kind }, { ...option, kind, route: { ...route, material: "ABS" } }, 100), false);
  }
});

test("a supplier outcome must match its saved quantity and current entered price", () => {
  const option: DecideOption = { id: "supplier", kind: "supplier", label: "Keep buying", sub: "", cost: 20, priceSource: "you", off: false, route: null };
  const gov = { user_disposition: "supplier", disposition_basis: { supplier: true, quantity: 100, usd_each: 20, price_source: "you" } } as CostDecisionGovernance;
  assert.equal(isRecordedOption(gov, option, 100), true);
  assert.equal(isRecordedOption(gov, option, 1000), false);
  assert.equal(isRecordedOption(gov, { ...option, cost: 25 }, 100), false);
  assert.equal(isRecordedOption({ ...gov, disposition_basis: null }, option, 100), false);
});

test("the saved supplier decision belongs to the recorded source, even when the amounts match", () => {
  const option: DecideOption = { id: "supplier", kind: "supplier", label: "Keep buying", sub: "", cost: 0.025, off: false, route: null };
  for (const from of ["parts_list", "you", null] as const) {
    const gov = { user_disposition: "supplier", approval_status: "approved",
      disposition_basis: { supplier: true, quantity: 100000, usd_each: 0.025, price_source: from } } as CostDecisionGovernance;
    for (const source of ["parts_list", "you", null] as const) {
      assert.equal(isRecordedOption(gov, { ...option, priceSource: source }, 100000), from != null && from === source);
    }
  }
  const unpriced = { user_disposition: "supplier", disposition_basis: { supplier: true, quantity: 100, usd_each: null, price_source: null } } as CostDecisionGovernance;
  assert.equal(isRecordedOption(unpriced, { ...option, cost: null }, 100), true);
  assert.equal(isRecordedOption(unpriced, { ...option, cost: null, off: true }, 100), false);
  assert.equal(isRecordedOption(unpriced, option, 100), false);
});

test("a choice on an earlier check of the part is offered on the new record", () => {
  const recs = [
    { id: "NEW", user_disposition: null, disposition_basis: null },
    { id: "MID", user_disposition: "acquire", disposition_basis: { process: "injection_molding", material: "PP (Molded)", quantity: 1000 } },
    { id: "OLD", user_disposition: "inhouse", disposition_basis: { process: "fdm", material: "PLA", quantity: 100 }, disposition_updated_at: "2026-10-20T10:00:00Z" },
  ] as never;
  assert.deepEqual(earlierChoiceFrom(recs, "NEW"), { process: "fdm", material: "PLA", quantity: 100, kind: "inhouse", at: "2026-10-20T10:00:00Z", recordId: "OLD" });
  assert.equal(earlierChoiceFrom(recs, "OLD"), null, "the record on screen is not an earlier one");
  assert.equal(earlierChoiceFrom([], null), null);
});

test("an outdated supplier choice cannot sign the current terms or overwrite a note's price", () => {
  const option: DecideOption = { id: "supplier", kind: "supplier", label: "Keep buying", sub: "", cost: 0.004, priceSource: "you", off: false, route: null };
  const saved = { user_disposition: "supplier", approval_status: "approved",
    disposition_basis: { supplier: true, quantity: 100, usd_each: 0.004, price_source: "you" } } as CostDecisionGovernance;
  assert.throws(() => decisionBody(saved, { ...option, off: true }, 100, "Check"), /current supplier price/);
  assert.deepEqual(decisionBody(saved, option, 100, "Check"), { disposition: "supplier", note: "Check" });
  const expected_supplier = { usd_each: 0.004, source: "you" };
  for (const changed of [{ ...saved, supplier_basis_changed: true }, { ...saved, disposition_basis: null }]) {
    assert.equal(isRecordedOption(changed, option, 100), false);
    assert.deepEqual(decisionBody(changed, option, 100, "Check"), { disposition: "supplier", note: "Check", quantity: 100, expected_supplier });
  }
  assert.deepEqual(decisionBody(saved, option, 200, "Check"), { disposition: "supplier", note: "Check", quantity: 200, expected_supplier });
  for (const price of [{ cost: null, priceSource: null }, { cost: 0.0049, priceSource: "parts_list" }] as const) {
    assert.deepEqual(decisionBody(null, { ...option, ...price }, 100, "Check"), {
      disposition: "supplier", note: "Check", quantity: 100,
      expected_supplier: { usd_each: price.cost, source: price.priceSource },
    });
  }
  const blank = { user_disposition: "supplier", disposition_basis: { supplier: true, quantity: 100 } } as CostDecisionGovernance;
  assert.equal(isRecordedOption(blank, { ...option, cost: null, priceSource: null }, 100), false);
  for (const cost of [0, NaN, -1, Infinity]) {
    const bad = { ...saved, disposition_basis: { ...saved.disposition_basis!, usd_each: cost } };
    assert.equal(isRecordedOption(bad, { ...option, cost }, 100), false);
  }
});
