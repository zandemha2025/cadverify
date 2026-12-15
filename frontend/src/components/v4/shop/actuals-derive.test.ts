import assert from "node:assert/strict";
import test from "node:test";

import { bandPos, countRecords, loggedUnitCost, methodRows, parseJob, rangeOf, replyPartLabel, supplierReplies, type GtRecord, type JobForm } from "./actuals-derive.ts";
import type { EstimateRow } from "./shop-api.ts";

const rec = (process: string, stand_in = false): GtRecord => ({ part_id: "a.stl", process, quantity: 10, actual_unit_cost_usd: 30, stand_in, calibration_eligible: !stand_in, source: "PO-1", created_at: null });

test("logged unit prices preserve supplier precision, currency and missing amounts", () => {
  const show = (actual_unit_cost_usd: number | null, currency?: string) => loggedUnitCost({ actual_unit_cost_usd, currency });
  assert.equal(show(0.0001, "USD"), "$0.0001");
  assert.equal(show(0.0000015), "$0.0000015");
  assert.equal(show(4e-8), "$0.00000004");
  assert.equal(show(1.4e-12), "$1.4e-12");
  assert.equal(show(4e-8, "EUR"), "EUR 0.00000004");
  assert.equal(show(0.004), "$0.004");
  assert.equal(show(0.1256755), "$0.125676");
  assert.equal(show(12.75), "$12.75");
  assert.equal(show(1250), "$1,250.00");
  assert.equal(show(0.004, "EUR"), "EUR 0.004");
  assert.equal(show(0), "$0.00");
  assert.equal(show(null), "—");
  assert.equal(show(NaN), "—");
});

test("stand-ins never count as real records", () => {
  assert.deepEqual(countRecords([rec("cnc_3axis"), rec("cnc_3axis", true), rec("sls")]), { real: 2, standIn: 1 });
  assert.deepEqual(countRecords(null), { real: 0, standIn: 0 });
});

test("method rows: owned methods and logged methods, measured only from real held-out results", () => {
  const machines = [{ process: "cnc_3axis", name: "Haas VF-2" }, { process: "mjf", name: "HP 5200" }];
  const records = [rec("cnc_3axis"), rec("cnc_3axis"), rec("cnc_3axis", true), rec("sls")];
  const base = { machines, records, savedProcesses: ["cnc_3axis", "cnc_3axis", null], estimates: [] as (EstimateRow | null)[] };
  const rows = methodRows({ ...base, recal: null });
  assert.deepEqual(rows.map((r) => [r.process, r.real, r.savedParts, r.heldOut, r.measured]), [
    ["cnc_3axis", 2, 2, null, false],
    ["mjf", 0, 0, null, false],
    ["sls", 1, 0, null, false],
  ]);
  const recal = { n_real: 9, n_records: 10, n_skipped: 0, validated: true, validated_processes: ["cnc_3axis"], claim: "x", heldout_metrics_real: { per_process: { cnc_3axis: { n: 3 } } } };
  const after = methodRows({ ...base, recal });
  assert.deepEqual(after.map((r) => [r.process, r.heldOut, r.measured]), [["cnc_3axis", 3, true], ["mjf", 0, false], ["sls", 0, false]]);
  // Without a recalibration this session, a saved estimate's validated band says so.
  const est = { process: "mjf", confidence: { validated: true, n_samples: 4 } } as EstimateRow;
  assert.deepEqual(methodRows({ ...base, estimates: [est], recal: null })[1], { process: "mjf", machines: ["HP 5200"], savedParts: 0, real: 0, heldOut: 4, measured: true });
});

const form: JobForm = { part: "bored-block-mm.iges", process: "cnc_3axis", quantity: "10", cost: "31.80", material: "aluminum", kind: "invoice", source: "PO-77", date: "2026-10-01", machineH: "1.2", setupH: "", laborH: "0.5", inspectH: "" };

test("log a job: a valid form becomes the API body; blanks stay unknown", () => {
  const r = parseJob(form);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(r.body, {
    part_id: "bored-block-mm.iges", process: "cnc_3axis", quantity: 10, actual_unit_cost_usd: 31.8, material_class: "aluminum",
    source: "PO-77", source_type: "invoice", invoice_date: "2026-10-01",
    actual_machine_hours: 1.2, actual_setup_hours: null, actual_labor_hours: 0.5, actual_inspection_hours: null,
  });
});

test("log a job: malformed values are reported, never coerced", () => {
  const r = parseJob({ ...form, part: " ", quantity: "1.5", cost: "0", date: "2026-02-30", machineH: "1h" });
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.deepEqual(Object.keys(r.errors).sort(), ["cost", "date", "machineH", "part", "quantity"]);
  assert.equal(r.errors.quantity, "Whole number, 1 or more.");
});

test("log a job: machine hours alone are an actual; neither is asked for", () => {
  const r = parseJob({ ...form, cost: "", machineH: "2.5" });
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.body.actual_unit_cost_usd, null);
    assert.equal(r.body.actual_machine_hours, 2.5);
  }
  const none = parseJob({ ...form, cost: "", machineH: "" });
  assert.equal(none.ok, false);
  if (!none.ok) assert.equal(none.errors.cost, "Cost each, machine hours each, or both.");
});

test("a part's range comes from its estimate's band", () => {
  const e = { unit_cost_usd: 31.54, confidence: { low_usd: 15.77, high_usd: 47.31, point_usd: 31.54, half_width_pct: 50, validated: false, n_samples: 0 } } as EstimateRow;
  const r = rangeOf(e)!;
  assert.deepEqual(r, { point: 31.54, low: 15.77, high: 47.31, pct: 50, measured: false, basis: "No verified job data" });
  assert.equal(Math.round(bandPos(r, r.point)), 50);
  assert.equal(bandPos(r, r.low), 6);
  assert.equal(rangeOf(null), null);
});

test("only backend cost-pool candidates count toward the legacy floor", () => {
  const sample = rec("cnc_3axis");
  const logged = [
    { ...sample, calibration_eligible: true },
    { ...sample, source_type: "quote", calibration_eligible: false },
    { ...sample, actual_unit_cost_usd: null, calibration_eligible: false },
    { ...sample, calibration_eligible: undefined },
  ];
  assert.deepEqual(countRecords(logged), { real: 1, standIn: 3 });
  assert.equal(methodRows({ machines: [], records: logged, savedProcesses: [], estimates: [], recal: null })[0].real, 1);
});

test("the shop chart distinguishes adjusted, synthetic and invalid ranges", () => {
  const confidence = { low_usd: 9, high_usd: 14, point_usd: 10, half_width_pct: 40, method: "measured-residual", validated: true, n_samples: 8 };
  const row: EstimateRow = { process: "cnc_3axis", material: "6061-T6", quantity: 10, unit_cost_usd: 11, confidence, drivers: [] };
  const r = rangeOf(row)!;
  assert.deepEqual(r, { point: 10, low: 9, high: 14, pct: null, measured: true, basis: "Based on 8 real cost records" });
  assert.equal(bandPos(r, r.point), 23.6);
  assert.deepEqual(rangeOf({ ...row, confidence: { ...confidence, validated: false } }), { ...r, measured: false, basis: "Based on synthetic data" });
  assert.equal(rangeOf({ ...row, confidence: { ...confidence, high_usd: 8 } }), null);
  assert.equal(rangeOf({ ...row, confidence: { ...confidence, point_usd: NaN } }), null);
});

test("the replies view finds supplier responses outside the newest 25 jobs", () => {
  const jobs = Array.from({ length: 26 }, () => rec("cnc"));
  const reply = { ...rec("sheet_metal", true), unverified_quote: true, shop: "  長崎 • القاهرة • PiÈCE",
    quantity: 1000000, part_id: "e".repeat(64), actual_unit_cost_usd: 0.004, notes: "Internal note" };
  const other = { ...reply, shop: null, quantity: 4, part_id: "base", part_number: "Wheel-03" };
  const manual = { ...reply, source_type: "quote", unverified_quote: false };
  const rows = [...jobs, manual, reply, other];
  assert.deepEqual(supplierReplies(rows, ""), [reply, other]);
  for (const q of [
    "pièce", "  長崎", "القاهرة", "1000000", "1,000,000", "1,000,000 parts",
    "eeee", "Part ID eeeeeeee…eeeeeeee", "EEEEEEEE…eeeeeeee", "e".repeat(64),
  ]) {
    assert.deepEqual(supplierReplies(rows, q), [reply]);
  }
  assert.deepEqual(supplierReplies(rows, "wheel-03"), [other]);
  assert.deepEqual(supplierReplies(rows, "internal note"), []);
  assert.deepEqual(supplierReplies(jobs, ""), []);
  assert.deepEqual(supplierReplies([manual], ""), []);
});

test("order sizes match whole quantities while shop and part searches still accept fragments", () => {
  const rows = [1, 2, 12, 22, 2000, 12000, 20000].map(quantity => ({
    ...rec("cnc"), unverified_quote: true, quantity, shop: "North works", part_id: "hub.step",
  }));
  const search = (query: string) => supplierReplies(rows, query).map(row => row.quantity);
  assert.deepEqual(search("1 part"), [1]);
  assert.deepEqual(search("2 parts"), [2]);
  for (const term of ["2000", "2,000", " 2,000 PARTS ", "2000 parts"]) assert.deepEqual(search(term), [2000]);
  assert.deepEqual(search("20 parts"), []);
  assert.deepEqual(search("2,00 parts"), []);

  const named = { ...rows[2], shop: "Station 42 Parts", part_number: "Bracket-206" };
  assert.deepEqual(supplierReplies([named], "42"), [named]);
  assert.deepEqual(supplierReplies([named], "ket-20"), [named]);
  assert.deepEqual(supplierReplies([named], "2 parts"), []);
});

test("a reply identifies an unknown part by its own abbreviated ID", () => {
  const row = { part_id: "a".repeat(56) + "b".repeat(8), part_number: null };
  assert.equal(replyPartLabel(row), "Part ID aaaaaaaa…bbbbbbbb");
  assert.equal(replyPartLabel({ ...row, part_number: "AB-123" }), "AB-123");
  assert.equal(replyPartLabel({ part_id: "bracket.step" }), "bracket.step");
});
