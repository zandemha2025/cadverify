import assert from "node:assert/strict";
import test from "node:test";
import type { CostEstimate, CostReport } from "@/lib/api";
import { chooseBody, type Choice } from "./choice.ts";
import { choiceMethod } from "./choice-method.ts";
import { buildMethods } from "./model.ts";

const process = "cnc_3axis";
const saved: Choice = { process, material: "PA12", quantity: 100, kind: "outside", at: null };
const pp = { process, material: "PP", quantity: 10, dfm_ready: true, dfm_verdict: "pass", unit_cost_usd: 15 } as CostEstimate;
const pa = { ...pp, material: "PA12", unit_cost_usd: 17 };

function setup(...grades: CostEstimate[]) {
  const cost = { estimates: [pp, ...grades], quantities: [10] } as CostReport;
  const [m] = buildMethods({ cost, validation: null, machines: [] });
  return { m, cost };
}

test("Keep it uses the recorded grade and outside decision, even with a cheaper grade and a machine", () => {
  const { m, cost } = setup(pa);
  const kept = choiceMethod({ ...m, inHouse: "Mill" }, saved, cost, 10);
  assert.equal(kept.material, "PA12");
  assert.equal(kept.prices.get(10), pa);
  assert.deepEqual(chooseBody(kept.prices.get(10)!, !!kept.inHouse), {
    process, material: "PA12", quantity: 10, disposition: "outside",
  });
  assert.equal(m.prices.get(10), pp);
});

test("a missing or blocked grade cannot be kept as another grade or moved outside", () => {
  for (const grades of [[], [{ ...pa, dfm_ready: false }], [{ ...pa, route_complete: false }], [pa, pa]]) {
    const { m, cost } = setup(...grades);
    assert.equal(choiceMethod(m, saved, cost, 10).prices.has(10), false);
  }
  const { m, cost } = setup(pa);
  assert.equal(choiceMethod(m, { ...saved, kind: "inhouse" }, cost, 10).prices.has(10), false);
});
