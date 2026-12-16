import assert from "node:assert/strict";
import test from "node:test";
import {
  allowanceText,
  answerText,
  bucketBreakdown,
  compareLine,
  catalogSaving,
  catalogTotal,
  listPriceWarning,
  countLine,
  machinesText,
  rowName,
  runTitle,
  runningRateLines,
  scopedRows,
  unlistedRows,
  breakdownOf,
  capabilityGroups,
  catalogAccess,
  batchEntryNote,
  batchPrompt,
  canStartBatch,
  filterRows,
  fitNote,
  hoursText,
  machineLine,
  money,
  massText,
  materialLine,
  partLine,
  planFiles,
  rowWords,
  sortRows,
  totalsText,
  zipEntryName,
  type BoardRow,
  groupNotPriced,
  listProblemsOf,
  notPricedLine,
  notPricedText,
} from "./catalog-model.ts";

const row = (o: Partial<BoardRow>): BoardRow => ({
  item_id: "i",
  filename: "part.step",
  part_number: null,
  status: "completed",
  part_key: "k",
  analysis_id: "a",
  cost_decision_id: "d",
  quantity: 10,
  quantity_source: "run",
  verdict: "makeable_in_house",
  bucket: "in_house",
  reason: "On your Haas VF-2 · 6061-T6 Aluminum",
  route: { process: "cnc_3axis", machine: "Haas VF-2", owned: true },
  material: { declared: null, class: null, note: null, name: "6061-T6 Aluminum", mass_kg_each: 0.27, mass_basis: "x" },
  hours_each: 0.25,
  hours_total: 2.5,
  mass_kg_total: 2.7,
  unit_cost_usd: 30,
  total_cost_usd: 300,
  price_withheld: null,
  machine_rate_usd: 48.75,
  marginal: true,
  capability: null,
  cheaper_outside: null,
  duration_ms: 1000,
  error: null,
  ...o,
});

test("numbers read as an ops owner reads them, and a missing one stays missing", () => {
  assert.deepEqual([hoursText(0.004), hoursText(0.25), hoursText(1.31), hoursText(41.2), hoursText(1204), hoursText(null)], ["<1 min", "15 min", "1.3 h", "41 h", "1,204 h", "—"]);
  assert.deepEqual([massText(0.0089), massText(0.27), massText(1.274), massText(31.5), massText(312.4), massText(undefined)], ["9 g", "270 g", "1.27 kg", "31.5 kg", "312 kg", "—"]);
  // A tiny part (the engine's structured mass, 0.04 g) reads under a gram, never "1 g" or "0 g".
  assert.deepEqual([massText(0.0000412), massText(0.0006)], ["<1 g", "1 g"]);
});

test("a part's line leads with machine time, material and ownership, then the price", () => {
  const line = partLine(row({ quantity: 25, hours_total: 6.25, total_cost_usd: 750 }));
  assert.deepEqual(line, {
    time: "15 min each · 6.3 h for 25",
    material: "6061-T6 Aluminum · 270 g each",
    ownership: "Your Haas VF-2 · running rate $48.75/h",
    price: "$30.00 each · $750 for 25",
  });
  const outside = partLine(row({ bucket: "outside", route: { process: "fdm", machine: null, owned: false }, marginal: false }));
  assert.equal(outside.ownership, "Not owned · a filament printer would be an acquisition");
  const fit = partLine(row({ bucket: "new_machine", route: { process: "wire_edm", machine: null, owned: false }, capability: { process: "wire_edm", gate: "envelope", human: "x" } }));
  assert.equal(fit.ownership, "You own a wire EDM; too small for it");
  const qual = partLine(row({ bucket: "new_machine", route: { process: "cnc_3axis", machine: null, owned: false }, capability: { process: "cnc_3axis", gate: "material", need: "Delrin (POM)", human: "x" } }));
  assert.equal(qual.ownership, "You own a 3-axis mill; not qualified for Delrin (POM)");
  const regraded = partLine(row({ material: { declared: "ABS", class: "polymer", note: null, name: "Delrin (POM)", mass_kg_each: 1.2, mass_basis: "x" } }));
  assert.equal(regraded.material, "Delrin (POM) · 1.20 kg each · listed ABS");
  const same = partLine(row({ material: { declared: "PLA", class: "polymer", note: null, name: "PLA", mass_kg_each: 0.004, mass_basis: "x" } }));
  assert.equal(same.material, "PLA · 4 g each");
  const withheld = partLine(row({ unit_cost_usd: null, total_cost_usd: null, price_withheld: "Walls under 0.8 mm" }));
  assert.equal(withheld.price, "Withheld: Walls under 0.8 mm");
  const none = partLine(row({ bucket: "cant_make", hours_each: null, hours_total: null, unit_cost_usd: null, total_cost_usd: null, route: null, material: { declared: "304 SS", class: "stainless", note: null, name: null, mass_kg_each: null, mass_basis: null } }));
  assert.deepEqual(none, { time: "—", material: "304 SS", ownership: "—", price: "—" });
});

test("sorting by bucket keeps the four in order; by hours, cost or mass the biggest first and missing last", () => {
  const rows = [
    row({ filename: "c.stl", bucket: "cant_make", hours_total: null }),
    row({ filename: "a.stl", bucket: "in_house", hours_total: 1 }),
    row({ filename: "b.stl", bucket: "in_house", hours_total: 9 }),
    row({ filename: "n.stl", bucket: "new_machine", hours_total: 20 }),
    row({ filename: "o.stl", bucket: "outside", hours_total: null }),
  ];
  assert.deepEqual(sortRows(rows, "bucket").map((r) => r.filename), ["b.stl", "a.stl", "o.stl", "n.stl", "c.stl"]);
  assert.deepEqual(sortRows(rows, "hours").map((r) => r.filename), ["n.stl", "b.stl", "a.stl", "c.stl", "o.stl"]);
  assert.deepEqual(sortRows(rows, "name").map((r) => r.filename), ["a.stl", "b.stl", "c.stl", "n.stl", "o.stl"]);
});

test("filters by bucket and by words in the name, part number, reason or machine", () => {
  const rows = [row({ filename: "bracket.step", part_number: "BRK-1" }), row({ filename: "housing.stl", bucket: "outside", reason: "No machine of yours does resin printing", route: null })];
  assert.equal(filterRows(rows, "outside", "").length, 1);
  assert.equal(filterRows(rows, "all", "brk").length, 1);
  assert.equal(filterRows(rows, "all", "resin").length, 1);
  assert.equal(filterRows(rows, "all", "vf-2").length, 1);
  assert.equal(filterRows(rows, "in_house", "resin").length, 0);
});

test("parts needing a new machine group by the capability they lack", () => {
  const cap = (need: string) => ({ process: "cnc_3axis", gate: "material", need, human: `not qualified for ${need}` });
  const groups = capabilityGroups([
    row({ bucket: "new_machine", capability: cap("304 Stainless") }),
    row({ bucket: "new_machine", capability: cap("304 Stainless") }),
    row({ bucket: "new_machine", capability: { process: "fdm", gate: "envelope", human: "needs 300 mm" } }),
    row({ bucket: "in_house" }),
  ]);
  assert.deepEqual(groups.map((g) => [g.text, g.rows.length]), [["3-axis mill qualified for 304 Stainless", 2], ["Filament printer with a larger work area", 1]]);
});

test("bucket totals say how many parts each sum covers", () => {
  assert.equal(totalsText({ parts: 3, quantity: 30, hours: 41.2, hours_parts: 3, mass_kg: 12.4, mass_parts: 2, cost_usd: 3420, cost_parts: 3 }), "41 h · 12.4 kg (2 of 3) · $3,420");
  assert.equal(totalsText({ parts: 0, quantity: 0, hours: null, hours_parts: 0, mass_kg: null, mass_parts: 0, cost_usd: null, cost_parts: 0 }), "");
});

test("a Pro single check can start while its free batch still needs a phone", () => {
  const pro = { plan: "pro", phone_verification_required: false };
  const catalog = { eligible: true, cap: 7, remaining: 7, phone_verification_required: true };
  const allowed = catalogAccess({ ...pro, catalog, phone_verification_available: true });
  assert.ok(allowed.kind === "free" && allowed.phone === "required");
  assert.equal(canStartBatch(allowed), true);
  const blocked = catalogAccess({ ...pro, catalog, phone_verification_available: false });
  assert.equal(canStartBatch(blocked), false);
  assert.match(batchPrompt(blocked, 1, 2), /phone check.*Unzip it and choose one part/);
  assert.match(batchEntryNote(blocked), /phone check/);
  const verified = catalogAccess({ ...pro, catalog: { ...catalog, phone_verification_required: false }, phone_verification_available: false });
  assert.equal(canStartBatch(verified), true);
  assert.ok(verified.kind === "free" && verified.phone === "none");
  assert.equal(canStartBatch(catalogAccess({ ...pro, catalog })), false);
  assert.equal(canStartBatch(catalogAccess({ ...pro, catalog: { eligible: true, remaining: 7 } })), false);
});

test("who may run one: pilot, a work email's free parts, or personal email", () => {
  assert.equal(catalogAccess({ plan: "pilot" }).kind, "pilot");
  assert.equal(catalogAccess({ plan: "trial", catalog: { eligible: false, unlimited: false, cap: 0 } }).kind, "personal");
  assert.equal(catalogAccess(null).kind, "unknown");
  const free = catalogAccess({ plan: "trial", phone_verification_available: true, catalog: { eligible: true, phone_verification_required: true, unlimited: false, cap: 50, used: 12, reserved: 0, remaining: 38 } });
  assert.equal(free.kind, "free");
  assert.equal(free.kind === "free" && free.phone, "required");
  assert.equal(allowanceText(free), "38 of 50 free catalog parts left");
  assert.equal(allowanceText(catalogAccess({ plan: "trial", catalog: { eligible: true, phone_verification_required: false, cap: 50, used: 0, reserved: 0, remaining: 50 } })), "50 free catalog parts");
  assert.equal(allowanceText(catalogAccess({ plan: "trial", catalog: { eligible: true, phone_verification_required: false, cap: 50, used: 50, reserved: 0, remaining: 0 } })), "All 50 free catalog parts used");
  assert.match(fitNote(52, free) ?? "", /^52 files and 38 free parts left/);
  assert.equal(fitNote(10, free), null);
});

test("picked files: CAD in, one ZIP alone, a CSV is the parts list, the rest named and left out", () => {
  const f = (name: string, size = 1000, path = name) => ({ name, size, path });
  const plan = planFiles([f("a.step"), f("b.STL"), f("c.igs", 0), f("d.sldprt"), f("notes.pdf"), f("parts.csv"), f(".DS_Store"), f("big.stp", 200 * 1024 * 1024), f("a.step", 1000, "a.step")]);
  assert.deepEqual(plan.cad.map((x) => x.name), ["a.step", "b.STL"]);
  assert.equal(plan.list?.name, "parts.csv");
  assert.deepEqual(plan.skipped, [
    { name: "c.igs", why: "empty file" },
    { name: "d.sldprt", why: "native CAD or drawing: export STEP" },
    { name: "notes.pdf", why: "not a CAD file" },
    { name: "big.stp", why: "over 100 MB" },
  ]);
  assert.equal(plan.problem, null);
  assert.equal(planFiles([f("set.zip"), f("a.step")]).problem, "Choose one ZIP, or loose files and folders, not both.");
  assert.equal(planFiles([f("notes.pdf")]).problem, "None of these is a STEP, STL or IGES file.");
  assert.match(planFiles([f("a.step", 5000)], { maxZipBytes: 1024 }).problem ?? "", /Split them into two runs/);
  assert.equal(planFiles([f("set.zip", 5000)]).zip?.name, "set.zip");
});

test("ZIP entry names keep the folder, never climb out of it", () => {
  assert.equal(zipEntryName({ name: "a.step", path: "catalog/brackets/a.step", size: 1 }), "catalog/brackets/a.step");
  assert.equal(zipEntryName({ name: "a.step", path: "../../etc/a.step", size: 1 }), "etc/a.step");
  assert.equal(zipEntryName({ name: "a.step", path: "", size: 1 }), "a.step");
});

test("the material a route uses leads, the part's own mass beside it when they differ", () => {
  const used = partLine(row({ material: { declared: null, class: null, note: null, name: "Mild Steel", mass_kg_each: 0.0471, mass_basis: "x", used_kg_each: 0.0518 } }));
  assert.equal(used.material, "Mild Steel · 52 g each · part 47 g");
  const same = partLine(row({ material: { declared: null, class: null, note: null, name: "PA12 (Nylon 12)", mass_kg_each: 0.024, mass_basis: "x", used_kg_each: 0.024 } }));
  assert.equal(same.material, "PA12 (Nylon 12) · 24 g each");
  assert.equal(totalsText({ parts: 2, quantity: 20, hours: 2, hours_parts: 2, mass_kg: 0.9, mass_parts: 2, used_kg: 1.04, used_parts: 2, cost_usd: 40, cost_parts: 2 }), "2.0 h · 1.04 kg · $40");
  const byMass = sortRows([row({ item_id: "a", filename: "a", used_kg_total: 1, mass_kg_total: 5 }), row({ item_id: "b", filename: "b", used_kg_total: 2, mass_kg_total: 1 })], "mass");
  assert.deepEqual(byMass.map((r) => r.item_id), ["b", "a"]);
});

test("a bucket's breakdown: hours by machine, material by grade, what a new machine needs", () => {
  const rows = [
    row({ item_id: "1", hours_total: 2.5, used_kg_total: 1.2, mass_kg_total: 0.9 }),
    row({ item_id: "2", hours_total: null, used_kg_total: null, mass_kg_total: 0.3 }),
    row({ item_id: "3", route: { process: "mjf", machine: "HP Jet Fusion 5200", owned: true }, hours_total: 7, used_kg_total: 0.4, mass_kg_total: 0.4, material: { declared: null, class: null, note: null, name: "PA12 (Nylon 12)", mass_kg_each: 0.04, mass_basis: "x" } }),
    row({ item_id: "4", bucket: "outside", route: { process: "fdm", machine: null, owned: false }, hours_total: 5, material: { declared: null, class: null, note: null, name: "PLA", mass_kg_each: 0.01, mass_basis: "x" } }),
    row({ item_id: "5", bucket: "new_machine", route: { process: "cnc_3axis", machine: null, owned: false }, hours_total: 3, capability: { process: "cnc_3axis", gate: "material", need: "Delrin (POM)", human: "not qualified for Delrin (POM)" } }),
    row({ item_id: "6", bucket: "new_machine", route: { process: "cnc_3axis", machine: null, owned: false }, hours_total: null, capability: { process: "cnc_3axis", gate: "material", need: "Delrin (POM)", human: "not qualified for Delrin (POM)" } }),
  ];
  const ih = bucketBreakdown(rows, "in_house");
  assert.deepEqual(ih.machines.map((m) => [m.machine, m.parts, m.hours, m.hours_parts]), [["HP Jet Fusion 5200", 1, 7, 1], ["Haas VF-2", 2, 2.5, 1]]);
  assert.deepEqual(machineLine(ih.machines[1]), { label: "On Haas VF-2", value: "2 parts · 2.5 h (1 of 2)" });
  assert.deepEqual(ih.materials.map((g) => [g.material, g.parts, g.used_kg, g.part_kg]), [["6061-T6 Aluminum", 2, 1.2, 1.2], ["PA12 (Nylon 12)", 1, 0.4, 0.4]]);
  assert.deepEqual(materialLine(ih.materials[0]), { label: "6061-T6 Aluminum", value: "1.20 kg used (1 of 2) · 2 parts" });
  const out = bucketBreakdown(rows, "outside");
  assert.deepEqual(machineLine(out.machines[0]), { label: "Filament printing, not owned", value: "1 part · 5.0 h" });
  assert.deepEqual(materialLine(out.materials[0]), { label: "PLA", value: "2.70 kg in the parts · 1 part" });
  const nm = bucketBreakdown(rows, "new_machine");
  assert.deepEqual(nm.missing.map((g) => [g.process, g.gate, g.need, g.parts, g.hours]), [["cnc_3axis", "material", "Delrin (POM)", 2, 3]]);
  // The server's breakdown wins when the board carries one.
  const board = { rows, breakdown: { in_house: { machines: [], materials: [], missing: [] } } } as never;
  assert.deepEqual(breakdownOf(board, "in_house").machines, []);
  assert.equal(breakdownOf({ rows } as never, "in_house").machines.length, 2);
});

test("a row's engine words read in the person's unit; its file name never changes", () => {
  const r = row({
    filename: "150-fit-box-60mm.stl",
    bucket: "outside",
    reason: "24 faces (100.0%) below 0.8mm min wall for fdm",
    unit_cost_usd: null,
    price_withheld: "walls under 0.8 mm",
    body: { file: "frame-40mm.stl", ids: [1], copies: 2, of: 4, shape: "Square tube 40 × 40 × 3 mm, 600 mm long", name: "Tube 600mm" },
  } as Partial<BoardRow>);
  const inch = rowWords(r, "in", "Flatness 0.05 mm");
  assert.equal(inch.reason, "24 faces (100.0%) below 0.031 in min wall for fdm");
  assert.equal(inch.body, "Tube 600mm of 4 in frame-40mm.stl · 2 per file · Square tube 1.575 × 1.575 × 0.118 in, 23.62 in long", "names keep their mm");
  assert.equal(inch.spec, "Flatness 0.002 in");
  assert.equal(inch.price, "Withheld: walls under 0.031 in");
  assert.equal(r.filename, "150-fit-box-60mm.stl");
  const mm = rowWords(r, "mm");
  assert.equal(mm.reason, "24 faces (100.0%) below 0.8mm min wall for fdm");
  assert.equal(mm.price, "Withheld: walls under 0.8 mm");
  assert.equal(mm.spec, null);
});

test("make against buy on a row: both prices, where the buy price comes from, and the saving", () => {
  const bought = row({
    bucket: "outside",
    unit_cost_usd: 5.13,
    route: { process: "sheet_metal", machine: null, owned: false },
    marginal: false,
    could_make: { process: "cnc_3axis", machine: "Haas VF-2", unit_cost_usd: 38.71, times: 7.5 },
    buy: { unit_cost_usd: 5.13, source: "model", text: null, process: "sheet_metal", same_process: false },
  });
  assert.equal(compareLine(bought), "Make $38.71 on your Haas VF-2 · Buy $5.13, outside estimate (sheet metal)");
  assert.equal(partLine(bought).ownership, "Bought · your Haas VF-2 could make it");
  const saved = row({
    make: { process: "cnc_3axis", machine: "Haas VF-2", unit_cost_usd: 20, low_usd: 16, high_usd: 26 },
    buy: { unit_cost_usd: 50, source: "parts_list", text: "$50.00 each", process: null, same_process: false },
    saving: { each: 30, total: 300, vs: "parts_list" },
  });
  assert.equal(compareLine(saved), "Make $20.00 on your Haas VF-2 · Buy $50.00, your parts list's price · saves $30.00 each");
  const shop = row({ make: { process: "cnc_3axis", machine: "Haas VF-2", unit_cost_usd: 43.42, low_usd: 35, high_usd: 56 }, buy: { unit_cost_usd: 54.63, source: "model", text: null, process: "cnc_3axis", same_process: true } });
  assert.equal(compareLine(shop), "Make $43.42 on your Haas VF-2 · Buy $54.63, outside estimate (3-axis milling, same process)");
  assert.equal(compareLine(row({ buy: { ...shop.buy!, process: null } })), "Buy $54.63, outside estimate");
  assert.equal(compareLine(row({})), null);
  assert.equal(rowName(row({ name: "bracket-assembly.step, body 1 of 3" })), "bracket-assembly.step, body 1 of 3");
});

test("a catalog comparison keeps the fractional prices that explain the line saving", () => {
  const part = row({
    quantity: 100000, unit_cost_usd: 0.004, total_cost_usd: 400,
    make: { process: "cnc_3axis", machine: "Mill", unit_cost_usd: 0.004, low_usd: 0.003, high_usd: 0.007 },
    buy: { unit_cost_usd: 0.025, source: "you", text: "$0.025 each", process: null, same_process: false },
    saving: { each: 0.021, total: 2100, vs: "you" },
  });
  assert.equal(compareLine(part), "Make $0.004 on your Mill · Buy $0.025, your price · saves $0.021 each");
  assert.equal(partLine(part).price, "$0.004 each · $400 for 100,000");
});

test("the run's answer leads with the saving against what you pay today, or says what's missing", () => {
  const answer = { parts: 54, make: 12, buy: 20, new_machine: 3, cant_make: 10, not_checked: 9, not_sorted: 0, checking: 0, undecided: 19, with_price: 12, saving_usd: 41200.4, saving_parts: 12, make_without_price: 0, make_cost_usd: 1000 };
  const board = { rows: [], has_list: true, answer } as never;
  const t = answerText(board)!;
  const single = answerText({ has_list: true, answer: { ...answer, make: 1, saving_parts: 1 } } as never)!;
  assert.match(single.head, /^Make this part in-house: save /);
  for (const [amount, shown] of [[0.05, "$0.05"], [12.52, "$12.52"], [1234.50, "$1,235"]]) {
    const line = answerText({ rows: [], has_list: true, answer: { ...answer, saving_usd: amount } } as never)!;
    assert.ok(line.head.includes(`save ${shown} `));
  }
  assert.equal(t.head, "Make these 12 parts in-house: save $41,200 a year against what you pay today");
  // A part that can't be made as drawn is answered, never "can't be decided yet" (op-28).
  assert.equal(t.sub, "Buy 20 · 3 need a new machine · 10 can’t be made as drawn · 9 not checked · parts on your list, at their listed quantities");
  assert.equal(t.missing, null);
  // op-07: ties are said apart, with the tolerance, and add nothing to the saving.
  const tied = answerText({ rows: [], has_list: true, answer: { ...answer, ties: 2 } } as never)!;
  assert.equal(tied.sub, "Buy 20 · 2 ties with no saving (within 2% or one cent of your price) · 3 need a new machine · 10 can’t be made as drawn · 9 not checked · parts on your list, at their listed quantities");
  const none = answerText({ rows: [], has_list: true, answer: { ...answer, saving_usd: null, saving_parts: 0, with_price: 0, make_without_price: 12 } } as never)!;
  assert.equal(none.head, "Make 12 parts in-house, buy 20");
  assert.equal(none.sub, "3 need a new machine · 10 can’t be made as drawn · 9 not checked · parts on your list, at their listed quantities");
  const mixed = answerText({ rows: [], has_list: true, answer: { ...answer, not_checked: 9, not_sorted: 3, not_priced: 3, checking: 4, undecided: 26 } } as never)!;
  assert.equal(mixed.sub, "Buy 20 · 3 need a new machine · 10 can’t be made as drawn · 16 can’t be decided yet (9 not checked, 3 not priced yet, 4 to go) · parts on your list, at their listed quantities");
  assert.equal(runTitle({ name: null, parts_list: { name: "parts-list.csv" } } as never), "parts-list");
  assert.equal(runTitle({ name: "Ridgeline-bought-parts" } as never), "Ridgeline-bought-parts");
  assert.equal(runTitle(null), "Catalog run");
  // While the run goes, nothing is decided yet: no "Buy all 0 parts".
  const going = answerText({ rows: [], has_list: true, answer: { ...answer, make: 0, buy: 0, new_machine: 0, cant_make: 0, not_checked: 0, checking: 6, undecided: 6, saving_usd: null, saving_parts: 0, make_without_price: 0 } } as never)!;
  assert.equal(going.head, "Checking 6 parts: the answer fills in as each one finishes");
  assert.match(none.missing ?? "", /^No saving yet: it needs what you pay today/);
  const some = answerText({ rows: [], has_list: true, answer: { ...answer, saving_parts: 5, make_without_price: 7 } } as never)!;
  assert.equal(some.head, "Make 12 parts in-house: save $41,200 a year against what you pay today (on the 5 with a current price)");
  assert.equal(some.missing, "7 in-house parts have no current price, so they aren’t in the saving.");
});

test("a material ScaleCAD doesn't price yet is said once, with its parts (op-03)", () => {
  const groups = [
    { material: "Brass C360", count: 4, parts: ["RFS-21047", "RFS-21048", "RFS-21052", "RFS-21055"] },
    { material: "bronze", count: 1, parts: ["RFS-21050"] },
  ];
  const answer = { parts: 7, make: 0, buy: 0, new_machine: 0, cant_make: 0, not_checked: 0, not_sorted: 7, checking: 0, undecided: 7, with_price: 0, saving_usd: null, saving_parts: 0, make_without_price: 0, make_cost_usd: null, not_priced: 5, not_priced_materials: groups };
  const t = answerText({ rows: [], has_list: true, answer } as never)!;
  // The same words as the pilot report (pilot_report_service.answer_words).
  assert.equal(t.sub, "7 can’t be decided yet (5 not priced yet, 2 not sorted) · parts on your list, at their listed quantities");
  assert.equal(t.missing, "Not priced yet: Brass C360 (4 parts: RFS-21047, RFS-21048, RFS-21052 and 1 more); bronze (1 part: RFS-21050). Their shapes were checked; they aren’t priced as anything else.");
  assert.equal(notPricedText([groups[1]], 3, true), "Not priced yet: bronze (1 part: RFS-21050). The run checks its shape and never prices it as anything else.");
  assert.equal(notPricedText([]), null);
});

test("counts: files in, parts out, machines as Your shop counts them, the list's parts apart", () => {
  const rows = Array.from({ length: 56 }, (_, i) => row({ item_id: String(i), listed: i < 54 }));
  const board = { rows, files: 50, has_list: true, split_files: [{ kind: "assembly" }, { kind: "assembly" }], machines: [{ name: "Haas VF-2", process: "cnc_3axis", count: 3, hourly_rate_usd: 85, capital_frac: 0.35, running_rate_usd: 55.25 }, { name: "Lathe", process: "cnc_turning", count: 1 }, { name: "X1C", process: "fdm" }] } as never;
  assert.equal(countLine(board), "50 files → 56 parts (2 assemblies split into bodies)");
  assert.equal(countLine({ rows: rows.slice(0, 3), files: 3, split_files: [] } as never), "3 parts");
  assert.equal(machinesText(board), "Against 5 machines");
  assert.equal(scopedRows(board).length, 54);
  assert.equal(unlistedRows(board).length, 2);
  assert.deepEqual(runningRateLines(board), ["Haas VF-2: $85.00/h you set, less 35% that pays for the machine itself (a typical share; set yours in Your shop): $55.25/h"]);
});

test("money reads a negative as minus dollars, never $-3", () => {
  assert.equal(money(-2.8, 0), "−$3");
  assert.equal(money(-0.001, 2), "$0.00");
  assert.equal(money(7023.5, 0), "$7,024");
});

test("a refused Check again says why on the board and offers the parts list when the files are gone (op-17)", async () => {
  const { recheckTrouble, recheckStarted } = await import("./catalog-model.ts");
  assert.equal(recheckTrouble(null), null);
  const gone = recheckTrouble({ code: "catalog_run_files_gone", message: "This run’s files are no longer stored, so its parts can’t be checked again here. Download its parts list (CSV) and start a new run with the same files." });
  assert.ok(gone);
  assert.equal(gone.title, "These parts can’t be checked again here");
  assert.match(gone.body, /no longer stored/);
  assert.equal(gone.offerList, true);
  const notReady = recheckTrouble({ code: "catalog_run_not_ready", message: "This run’s ZIP is still being unpacked." });
  assert.deepEqual(notReady && [notReady.title, notReady.offerList], ["This run has no parts yet", false]);
  // A refusal without words of its own still says something.
  const bare = recheckTrouble({ code: null, message: "" });
  assert.deepEqual(bare && [bare.title, bare.body], ["The parts weren’t checked again", "Try again in a minute."]);
  assert.equal(recheckStarted({ rechecking: ["a", "b"], files_gone: [] }), "Checking 2 parts again. Each lands back on its own row.");
  assert.equal(recheckStarted({ rechecking: ["a"], files_gone: ["b", "c"] }), "Checking 1 part again. It lands back on its own row. 2 files are no longer stored; start a new run with them.");
});

test("the running rate says, in its own cell, what you typed and the share left out (buyer-03)", () => {
  const machines = [{ name: "Haas VF-2", process: "cnc_3axis", hourly_rate_usd: 75, capital_frac: 0.35, capital_frac_set: false, running_rate_usd: 48.75 }];
  assert.equal(
    partLine(row({ quantity: 25 }), machines).ownership,
    "Your Haas VF-2 · running rate $48.75/h: $75.00/h you set, less a typical 35% that pays for the machine you already own",
  );
});

test("a parts list's unpriced specs group by wording, most parts first (op-04)", () => {
  const notes = [
    { row: 2, part: "RFS-21019", column: "certification", value: "EN 10204 3.1" },
    { row: 20, part: "RFS-21047", column: "finish", value: "Black oxide" },
    { row: 5, part: "RFS-21030", column: "certification", value: "EN 10204 3.1" },
    { row: 9, part: null, column: "certification", value: "en 10204 3.1" },
  ];
  const g = groupNotPriced(notes);
  assert.deepEqual(g.map((x) => [x.column, x.value, x.count]), [["certification", "EN 10204 3.1", 3], ["finish", "Black oxide", 1]]);
  assert.equal(notPricedLine(g[0], 1), "Certification “EN 10204 3.1” · 3 parts: RFS-21019 and 1 more");
  assert.equal(notPricedLine(g[0]), "Certification “EN 10204 3.1” · 3 parts: RFS-21019 and RFS-21030");
  assert.equal(notPricedLine(g[1]), "Finish “Black oxide” · 1 part: RFS-21047");
});

test("a run's refusal carries every parts-list problem", () => {
  const detail = { code: "INVALID_PARTS_LIST", problems: [{ row: 2, column: "quantity", value: "lots", why: "isn't a number", accepted: "a whole number", message: "Row 2: quantity 'lots' isn't a number" }, { nope: 1 }] };
  assert.equal(listProblemsOf(detail).length, 1);
  assert.deepEqual(listProblemsOf(null), []);
});

test("while a run goes, rows waiting their turn say Queued and only rows being checked say Checking, each heard once (op-27)", async () => {
  const { rowStatus, rowNotPricedLine, bucketDef } = await import("./catalog-model.ts");
  const waiting = row({ bucket: "checking", status: "pending", reason: "Checking" });
  const queued = row({ bucket: "checking", status: "queued", reason: "Queued" });
  const going = row({ bucket: "checking", status: "processing", reason: "Checking" });
  assert.deepEqual(rowStatus(waiting, waiting.reason), { text: "Queued", sr: null, color: rowStatus(queued, null).color });
  assert.equal(rowStatus(queued, queued.reason).text, "Queued");
  assert.deepEqual(rowStatus(going, going.reason), { text: "Checking", sr: null, color: bucketDef("checking").color });
  assert.notEqual(rowStatus(waiting, null).color, bucketDef("checking").color);
  // A finished row's reason says its bucket once: the bucket name only when the reason doesn't already.
  const skipped = row({ bucket: "not_checked", status: "skipped", reason: "Skipped" });
  assert.deepEqual(rowStatus(skipped, skipped.reason), { text: "Skipped", sr: "Not checked: ", color: bucketDef("not_checked").color });
  const nc = row({ bucket: "not_checked", status: "failed", reason: "Not checked" });
  assert.equal(rowStatus(nc, nc.reason).sr, null);
  // Brass isn't priced: said up front, while the part waits, so checking it again is no surprise.
  const brass = row({ bucket: "checking", status: "pending", material: { declared: "C360 brass", class: null, note: "C360 brass isn't priced in ScaleCAD yet", name: null, mass_kg_each: null, mass_basis: null } });
  assert.equal(rowNotPricedLine(brass), "Not priced yet: C360 brass. Checking finds problems; it won’t give a price.");
  assert.equal(rowNotPricedLine(going), null);
});

test("zero, negative, missing and withheld prices cannot advertise a saving", () => {
  const make = { process: "cnc_3axis", machine: "Mill", unit_cost_usd: 0.01, low_usd: null, high_usd: null };
  const buy = { unit_cost_usd: 1.005 / 7, source: "parts_list" as const, text: "$1.005 per 7", process: null, same_process: false };
  const saving = { each: (1.005 - 0.07) / 7, total: 0.94, vs: "parts_list" as const };
  const part = row({ make, buy, saving, quantity: 7, unit_cost_usd: 0.01, total_cost_usd: 0.07 });
  assert.equal(partLine(part).price, "$0.01 each · $0.07 for 7");
  assert.equal(catalogSaving(part)?.total, 0.94);
  assert.equal(catalogTotal(0.94), "$0.94");
  assert.equal(catalogSaving({ ...part, bucket: "outside" }), null);
  assert.equal(catalogSaving({ ...part, make: { ...make, unit_cost_usd: 0.50 } }), null);
  assert.equal(compareLine(part), "Make $0.01 on your Mill · Buy $0.143571, your parts list's price · saves $0.133571 each");
  for (const price of [0, -2, NaN, Infinity]) {
    assert.equal(partLine(row({ unit_cost_usd: price })).price, "—");
    assert.equal(compareLine({ ...part, buy: { ...buy, unit_cost_usd: price } }), "Make $0.01 on your Mill");
    assert.equal(compareLine({ ...part, make: { ...make, unit_cost_usd: price } }), "Buy $0.143571, your parts list's price");
    assert.doesNotMatch(compareLine({ ...part, saving: { ...saving, each: price } })!, /saves/);
  }
  assert.equal(compareLine({ ...part, price_withheld: "Finish incomplete" }), null);
  assert.equal(partLine({ ...part, price_withheld: "Finish incomplete" }).price, "Withheld: Finish incomplete");
  assert.doesNotMatch(compareLine({ ...part, tie: true })!, /saves/);
  assert.doesNotMatch(compareLine({ ...part, buy: null })!, /saves/);
  assert.doesNotMatch(compareLine({ ...part, buy: { ...buy, source: "model" } })!, /saves/);
});

test("a matched list row explains why the previous list price was excluded", () => {
  const current = { usd_each: 0.025, source: "parts_list" as const, text: "$2.50 per 100", lot: { price_usd: 2.5, per: 100 } };
  assert.equal(listPriceWarning(row({ current_price: current })), null);
  const different = row({ current_price: current, saved_list_price_differs: true });
  assert.match(listPriceWarning(different)!, /differs from this list.*excludes the saved list price/);
  assert.match(listPriceWarning({ ...different, current_price: null })!, /no current price.*excludes the saved list price/);
});
