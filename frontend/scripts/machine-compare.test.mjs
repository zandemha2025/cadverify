import assert from "node:assert/strict";
import { test } from "node:test";
import { checkAnnualQuote, checkDecisionLayout, checkComparison, checkOrderControls, checkRetainedPrice, labelMachine } from "./machine-compare.mjs";

const rate = (unit, machine, owned) => ({
  quantity: 100, process: "cnc_3axis", material: "6061-T6 Aluminum", unit_cost_usd: unit, owned_in_house: owned,
  drivers: [{ name: "machine_cost", value: machine }, { name: "labor_cost", value: 17.5 }],
});
const data = {
  width: 1280, tickets: ["$21.64 each", "$20.97 each"],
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
  assert.equal(checkComparison({ ...data, width: 320, tickets: [null, null] }), 20.97);
  for (const corrupt of [
    o => { o.rows[0][1] = "Haas VF-2"; },
    o => { o.rows[1][1] = "$20.97"; },
    o => { o.rows[2][2] = "$1.18"; },
    o => { o.rows[3][2] = "$17"; },
    o => { o.rows.pop(); },
    o => { o.machine = "$21.64"; },
    o => { o.tickets.reverse(); },
    o => { o.tickets[1] = ""; },
    o => { o.tickets[0] = "$21.60 each"; },
    o => { o.tickets[1] = "$20.97"; },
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

test("the full quantity picker must fit inside the visible comparison before and after selection", () => {
  const view = {
    toggleLines: [["Before", 1], ["Now", 1]],
    width: 320, height: 780, left: 35, right: 285, overflow: 0, navOverlap: 0, ticketOverlap: 0, ticketWidth: 0,
    choices: ["1", "100", "1,000", "2,000", "5,000", "10,000"].map((label, i) => ({
      label, left: 38 + 81 * (i % 3), right: 119 + 81 * (i % 3),
      top: i < 3 ? 190 : 234, bottom: i < 3 ? 234 : 278, reachable: true,
    })),
  };
  checkOrderControls(view);
  for (const corrupt of [
    v => { v.choices.pop(); },
    v => { v.choices[5].right = 333; },
    v => { v.choices[0].left = 12; },
    v => { v.choices[0].top = -2; },
    v => { v.choices[5].bottom = 810; },
    v => { v.choices[1].reachable = false; },
    v => { v.choices[5].label = "10,0"; },
    v => { v.choices[0].bottom -= 4; },
    v => { v.overflow = 22; },
    v => { v.width = 1280; },
    v => { v.ticketOverlap = 104; },
    v => { v.navOverlap = 64; },
    v => { v.toggleLines[0][1] = 2; },
    v => { v.toggleLines[1][1] = 2; },
  ]) {
    const changed = structuredClone(view);
    corrupt(changed);
    assert.throws(() => checkOrderControls(changed));
  }
  const desktop = {
    ...view, width: 1280, ticketWidth: 188, amountLines: 1,
    heading: {
      name: "Desk organizer — T-slot.stl", clipped: false, toolGap: 16, modelGap: 8,
      actions: ["X-ray", "Orientation", "Fit in assembly", "Share", "Export PDF", "Delete"],
    },
    dimensions: [["406.4 mm", 243], ["762 mm", 421], ["508 mm", 103]],
  };
  checkOrderControls(desktop, true);
  for (const mismatch of [
    { toolGap: -74 }, { name: "Other.stl" }, { clipped: true }, { modelGap: -3 }, { actions: [] },
  ]) {
    assert.throws(() => checkOrderControls({ ...desktop, heading: { ...desktop.heading, ...mismatch } }, true));
  }
  for (const amountLines of [0, 2]) assert.throws(() => checkOrderControls({ ...desktop, amountLines }, true));
  const covered = structuredClone(desktop);
  covered.dimensions[2][1] = -33;
  assert.throws(() => checkOrderControls(covered, true));
  assert.throws(() => checkOrderControls({ ...desktop, dimensions: [] }, true));
});

test("a plant label changes only the display name and must survive the full comparison", () => {
  const label = "Haas VF-2 · 台中 · ورشة ٤ · CNCMILL2026LINE03STATION027";
  const source = {
    catalog: [
      { name: "Haas VF-2", process: "cnc_3axis", hourly_rate_usd: 75, materials: ["aluminum"] },
      { name: "Haas VF-2SS", process: "cnc_3axis", hourly_rate_usd: 85 },
    ],
  };
  const stamped = labelMachine(source, label);
  assert.equal(source.catalog[0].name, "Haas VF-2");
  assert.deepEqual(stamped.catalog, [{ ...source.catalog[0], name: label }, source.catalog[1]]);
  assert.throws(() => labelMachine({ catalog: [] }, label));
  assert.throws(() => labelMachine({ catalog: [...source.catalog, source.catalog[0]] }, label));
  assert.throws(() => checkComparison(data, label));
  const named = structuredClone(data);
  named.rows[0][2] = label;
  assert.equal(checkComparison(named, label), 20.97);
});

test("a saved machine retry reuses the same part without another upload, charge or machine save", () => {
  const missing = { process: "investment_casting", finish_machining_excluded: { per_part_usd: 3 } };
  const receipt = {
    hash: "part-a", writes: ["add", "recheck", "recheck"],
    report: {
      saved: { id: "new" }, recheck: { source: "kept", mesh_hash: "part-a", checks_used: 0 },
      estimates: [...data.now, missing],
    },
    record: {
      id: "new", is_public: false, mesh_hash: "part-a",
      result: { material_class: "aluminum", estimates: [...data.now, { ...missing, route_complete: false, missing_operations: ["finish_machining"] }] },
    },
  };
  checkRetainedPrice(receipt);
  for (const corrupt of [
    v => { v.writes.splice(1, 0, "upload"); },
    v => { v.writes.push("add"); },
    v => { v.writes.push("recheck"); },
    v => { v.report.recheck.checks_used++; },
    v => { v.report.recheck.source = "upload"; },
    v => { v.report.recheck.mesh_hash = "part-b"; },
    v => { v.record.mesh_hash = "part-b"; },
    v => { v.record.id = "old"; },
    v => { v.record.is_public = true; },
    v => { v.record.result.estimates[0] = data.before[0]; },
    v => { v.record.result.estimates[1].missing_operations = []; },
  ]) {
    const changed = structuredClone(receipt);
    corrupt(changed);
    assert.throws(() => checkRetainedPrice(changed));
  }
});

test("after opening the saved decision on a phone, all five tabs clear the answer", () => {
  const view = {
    tabs: ["Process", "Cost", "Specs", "In-house", "Decision"].map(label =>
      ({ label, gutter: 4, height: 44, lines: 1, reachable: true })),
    selected: "Decision", bottom: 100, top: 112, height: 780,
  };
  checkDecisionLayout(view);
  // 390px phone. A fixed bar from 714 to 768 covered the start of the sheet.
  assert.throws(() => checkDecisionLayout({ ...view, bottom: 768, top: 665 }), /overlap/);
  for (const change of [{ gutter: 0.6 }, { height: 41 }, { reachable: false }, { lines: 2 }]) {
    const broken = structuredClone(view);
    Object.assign(broken.tabs[3], change);
    assert.throws(() => checkDecisionLayout(broken));
  }
  assert.throws(() => checkDecisionLayout({ ...view, selected: "In-house" }));
  assert.throws(() => checkDecisionLayout({ ...view, top: 900 }));
});

test("annual savings must use the price at the declared demand, even if the selected part is cheaper", () => {
  const estimates = [rate(37.9956, 1, true), { ...rate(33.1107, 1, true), quantity: 1000 }];
  const preview = "Making it on your mill at $37.9956 each saves $62.0044 each against what you pay.";
  const annual = "Making it on your mill at $33.1107 each saves $66.8893 each against what you pay, $66,889.30 a year for 1,000 parts.";
  checkAnnualQuote(preview, estimates, 100);
  checkAnnualQuote(annual, estimates, 1000);
  assert.throws(() => checkAnnualQuote(preview + " $62,004.40 a year for 1,000 parts.", estimates, 100));
  assert.throws(() => checkAnnualQuote(annual.replace("66,889.30", "62,004.40"), estimates, 1000));
  assert.throws(() => checkAnnualQuote(preview, estimates, 1000));
});
