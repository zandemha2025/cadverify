import assert from "node:assert/strict";
import { test } from "node:test";
import { checkComparison } from "./machine-compare.mjs";

const rate = (unit, machine, owned) => ({
  quantity: 100, process: "cnc_3axis", material: "6061-T6 Aluminum", unit_cost_usd: unit, owned_in_house: owned,
  drivers: [{ name: "machine_cost", value: machine }, { name: "labor_cost", value: 17.5 }],
});
const data = {
  quantity: 100, before: [rate(21.64, 1.8142, false)], now: [rate(20.97, 1.1792, true)],
  rows: [
    ["Where it’s made", "Outside", "Haas VF-2"],
    ["3-axis milling, each", "$21.64", "$20.97"],
    ["Machine time", "$1.8142", "$1.1792"],
    ["Labor", "$17.50", "$17.50"],
  ],
  machine: "$20.97", note: "Each part costs $0.67 less. The in-house rate is $48.75/h.",
};

test("the comparison names the new machine and keeps the change in price separate from machine time", () => {
  assert.equal(checkComparison(data), 20.97);
  for (const corrupt of [
    o => { o.rows[0][1] = "Haas VF-2"; },
    o => { o.rows[1][1] = "$20.97"; },
    o => { o.rows[2][2] = "$1.18"; },
    o => { o.rows[3][2] = "$17"; },
    o => { o.rows.pop(); },
    o => { o.machine = "$21.64"; },
    o => { o.note = "Each part costs $0.635 less."; },
    o => { o.now[0].quantity = 10; },
    o => { o.now[0].owned_in_house = false; },
    o => { o.now[0].material = "Steel"; },
    o => { o.now.push(o.now[0]); },
    o => { o.now[0].drivers.pop(); },
  ]) {
    const changed = structuredClone(data);
    corrupt(changed);
    assert.throws(() => checkComparison(changed));
  }
});
