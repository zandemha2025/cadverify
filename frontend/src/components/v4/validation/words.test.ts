import assert from "node:assert/strict";
import test from "node:test";

import type { Comparison, FactorEntry, Stats, Summary } from "./api.ts";
import { absPct, factorWord, actualLine, changeWord, contextLine, effectWord, hoursWord, metricWords, moneyWord, partLines, pctWord, rangeWord, summaryLine, whyNot } from "./words.ts";

test("the part page line reads like the brief", () => {
  assert.equal(actualLine("hours", { actual: 4.1, estimate: 4.4, low: 2.2, high: 6.6, error_pct: 7.32, inside: true }), "Your actual: 4.1 h, ScaleCAD 4.4 h (+7%)");
  assert.equal(actualLine("cost", { actual: 36, estimate: 40, low: 20, high: 60, error_pct: 11.1, inside: true }), "Your actual: $36.00 each, ScaleCAD $40.00 (+11%)");
  assert.equal(rangeWord("hours", { actual: 8, estimate: 4.4, low: 2.2, high: 6.6, error_pct: -45, inside: false }), "Outside ScaleCAD’s range, 2.2 h–6.6 h");
  assert.equal(rangeWord("hours", { actual: 8, estimate: 4.4, low: null, high: null, error_pct: -45, inside: null }), null);
});

test("the import preview and comparison range keep fractional cents", () => {
  const invoice = { estimate: 0.014, actual: 0.006, low: 0.007, high: 0.021, error_pct: 133.33, inside: false };
  assert.equal(moneyWord(invoice.actual), "$0.006");
  assert.equal(rangeWord("cost", invoice), "Outside ScaleCAD’s range, $0.007–$0.021");
  assert.equal(actualLine("cost", invoice), "Your actual: $0.006 each, ScaleCAD $0.014 (+133%)");
  assert.equal(moneyWord(0.0000015), "$0.0000015");
  assert.equal(moneyWord(0.00000004), "$0.00000004");
  assert.equal(moneyWord(1000.01), "$1,000.01");
});

test("small cycle times stay below one second and zero stays zero", () => {
  assert.equal(hoursWord(0.001 / 3600), "0.001 s");
  assert.equal(hoursWord(0.25 / 3600), "0.25 s");
  assert.equal(hoursWord(0), "0 s");
});

test("invoice previews keep fractional cents and label rounded rates", () => {
  assert.equal(moneyWord(0.00004), "$0.00004");
  assert.equal(moneyWord(0.1256755), "$0.1256755");
  assert.equal(moneyWord(1299.9945), "$1,299.9945");
  assert.equal(moneyWord(0.000000000001), "$0.000000000001");
  assert.equal(moneyWord(1 / 3), "about $0.333333");
  assert.equal(moneyWord(1e-13), "about $1e-13");
  assert.equal(moneyWord(-0.0025), "−$0.0025");
  assert.equal(moneyWord(0), "$0.00");
  for (const value of [undefined, null, NaN, Infinity]) assert.equal(moneyWord(value), "—");
});

test("a part keeps the invoice and range even if the comparison operands are rounded", () => {
  const cost = { actual: 0.00004, estimate: 0.00006, low: 0.00003, high: 0.00009, error_pct: 50, inside: true };
  assert.equal(actualLine("cost", cost), "Your actual: $0.00004 each, ScaleCAD $0.00006 (+50%)");
  assert.equal(rangeWord("cost", cost), "Inside ScaleCAD’s range, $0.00003–$0.00009");
  const shown = { actual: "$0.125676", estimate: "$0.25", error: "+98.9%", formula: "$0.25 ÷ $0.125676 − 1 = +98.9%" };
  const row = { ...cost, actual: 0.1256755, estimate: 0.25, low: 0.1, high: 0.3, error_pct: 98.93, shown };
  assert.equal(actualLine("cost", row), "Your actual: $0.1256755 each, ScaleCAD $0.25 (+98.9%)");
  assert.equal(metricWords("cost", row).formula, `Using rounded amounts · ${shown.formula}`);
});

test("comparison formulas keep their printed operands and time units", () => {
  const base = { actual: 1 / 3, estimate: 0.5, low: null, high: null, error_pct: 50, inside: null };
  const usd = { actual: "$0.333333", estimate: "$0.50", error: "+50.0%", formula: "$0.50 ÷ $0.333333 − 1 = +50.0%" };
  assert.deepEqual(metricWords("cost", { ...base, shown: usd }), {
    ...usd, actual: "about $0.333333", formula: `Using rounded amounts · ${usd.formula}`,
  });
  assert.deepEqual(metricWords("cost", { ...base, actual: 0.333333, shown: usd }), usd);
  const time = { actual: "20.00 min", estimate: "30.00 min", error: "+50.0%", formula: "30.00 min ÷ 20.00 min − 1 = +50.0%" };
  assert.deepEqual(metricWords("hours", { ...base, shown: time }), time);
});

test("numbers", () => {
  assert.equal(hoursWord(0.42), "25 min");
  assert.equal(hoursWord(0.0015), "5 s");
  assert.equal(hoursWord(0.0654), "3.9 min");
  assert.equal(hoursWord(12), "12 h");
  assert.equal(hoursWord(1234.4), "1,234 h");
  assert.equal(pctWord(-12.4), "−12%");
  assert.equal(pctWord(0.3), "0%");
  assert.equal(absPct(-13.6), "14%");
  assert.equal(factorWord(0.8796), "−12% (× 0.88)");
});

const stats = (n: number, parts: number, med = 14): Stats => ({ n, parts, median_abs_pct: med, median_pct: med, worst_pct: 38, worst: null, inside: n, with_range: n, enough: parts >= 8 });
const summary = (parts: number, extra: Partial<Summary> = {}): Summary => ({
  parts, actuals: parts, compared: parts, not_compared: 0, test: 0, min_parts: 8, min_per_method: 3, enough: parts >= 8,
  hours: stats(parts, parts), cost: stats(0, 0), per_process: [], ...extra,
});

test("descriptive comparisons require enough parts and never claim independent validation", () => {
  assert.equal(summaryLine(summary(3)), "3 parts with actuals. Comparisons start at 8 parts.");
  assert.equal(summaryLine(summary(1)), "1 part with actuals. Comparisons start at 8 parts.");
  assert.equal(summaryLine(summary(9)), "Median absolute error on 9 parts — machine hours 14%. These comparisons use the latest estimates.");
  assert.match(summaryLine(summary(9, { record_basis: "run" })), /estimates saved for this run/);
  assert.equal(summaryLine(summary(0, { actuals: 0, test: 4 })), "All matching rows are excluded from the summary.");
  assert.equal(summaryLine(summary(0, { actuals: 0 })), "No actuals matched to your parts yet.");
});

const entry = (e: Partial<FactorEntry>): FactorEntry => ({ n: 9, parts: 9, factor: 0.88, before_pct: 13.6, after_pct: 1.2, offer: true, why: "offer", ...e });

test("what a calibration would change, and why not", () => {
  assert.equal(changeWord("cnc_3axis", "hours", 0.88), "Your 3-axis milling runs 12% faster than ScaleCAD’s typical estimate");
  assert.equal(changeWord("fdm", "hours", 1.2), "Your filament printing takes 20% longer than ScaleCAD’s typical estimate");
  assert.equal(changeWord("cnc_turning", "cost", 1.05), "Your turning costs 5% more than ScaleCAD’s estimate");
  assert.equal(effectWord(entry({})), "Median error 14% now, 1% with it, on 9 parts.");
  assert.equal(whyNot(entry({ why: "org_few", offer: false }), "hours", 3), "8 parts with actuals are needed before a calibration is applied; you have 3.");
  assert.match(whyNot(entry({ why: "out_of_range", factor: 6 }), "hours", 9), /6× ScaleCAD’s\. Check the column is per part/);
  assert.equal(whyNot(entry({ why: "few", n: 2 }), "cost", 9), "2 actuals with costs; 3 or more are needed for this method.");
});

test("part lines put real numbers before test ones and say the context", () => {
  const row = (test: boolean): Comparison => ({
    id: String(test), part_key: "k", file_name: "a.step", part_number: null, record_id: "r", process: "cnc_3axis", quantity: 25, machine: "Haas VF-2",
    date: "2026-03-14", reference: "J-118", test, hours: { actual: 4.1, estimate: 4.4, low: 2.2, high: 6.6, error_pct: 7.3, inside: true }, cost: null, note: null, calibrated_record: false,
  });
  const lines = partLines([row(true), row(false)]);
  assert.equal(lines[0].row.test, false);
  assert.equal(contextLine(row(false)), "3-axis milling · 25 parts · on Haas VF-2 · J-118 · 14 Mar 2026");
  assert.match(contextLine(row(true)), /test numbers$/);
});

test("ce-11 / ce-12: rates the costs were compared at, hour lines and the calibration lead", async () => {
  const { calibrationLead, hourLineWord, ratesWord } = await import("./words.ts");
  const base = { parts: 2, actuals: 3, compared: 3, not_compared: 0, test: 0, min_parts: 8, min_per_method: 3, enough: false } as unknown as Summary;
  assert.equal(ratesWord({ ...base, rates_priced: [1], rates_excluded: 0 }), "Costs compared at your rates v1.");
  assert.equal(
    ratesWord({ ...base, rates_priced: [1], rates_excluded: 1 }),
    "Costs compared at your rates v1. 1 cost isn’t graded: its record was priced before your current rates. Re-check that part to compare.",
  );
  assert.equal(ratesWord({ ...base, rates_priced: [], rates_excluded: 0 }), null);
  assert.equal(
    hourLineWord({ line: "labor", label: "Labor a part", actual: 0.4, estimate: 0.5, error_pct: 25, shown: { estimate: "30.00 min", actual: "24.00 min", error: "+25.0%", formula: "30.00 min ÷ 24.00 min − 1 = +25.0%" } }),
    "Labor a part: yours 24.00 min, ScaleCAD 30.00 min · 30.00 min ÷ 24.00 min − 1 = +25.0%",
  );
  const f = (n: number) => ({ n, parts: n, factor: null, offer: false, why: "few" }) as FactorEntry;
  // Her three actuals: two 3-axis, one turning; 8 parts and 3 per method needed
  const lead = calibrationLead({ parts: 2, min_parts: 8, min_per_method: 3, enough: false, processes: [{ process: "cnc_3axis", hours: f(2), cost: f(2) }, { process: "cnc_turning", hours: f(0), cost: f(1) }] }, false);
  assert.match(lead, /^2 parts with actuals\. A calibration needs 8 parts or more, and 3 actuals for each method it changes \(.+ has 2, .+ has 1\)\.$/);
  assert.match(calibrationLead({ parts: 0, min_parts: 8, min_per_method: 3, enough: false, processes: [] }, false), /^Nothing to calibrate yet: no actual matches a checked part/);
});

test("what you paid suppliers is said apart, and never calibrates (op-18)", async () => {
  const { boughtLine, calibrationLead, summaryLine } = await import("./words.ts");
  const stats = { n: 25, parts: 25, median_abs_pct: 31.0, median_pct: 20.0, worst_pct: 80.0, worst: null, inside: 8, with_range: 25, enough: true };
  const none = { n: 0, parts: 0, median_abs_pct: null, median_pct: null, worst_pct: null, worst: null, inside: 0, with_range: 0, enough: false };
  const s = { parts: 0, actuals: 0, compared: 0, not_compared: 0, test: 0, min_parts: 8, min_per_method: 3, enough: false, hours: none, cost: none, per_process: [],
    bought: { population: "What you paid suppliers against ScaleCAD's outside price at the same quantity", actuals: 38, compared: 38, not_compared: 0, parts: 25, enough: true, cost: stats } } as never;
  assert.match(summaryLine(s), /No job you made in-house is logged yet/);
  assert.match(boughtLine({ ...s, record_basis: "run" }) ?? "", /this run’s outside estimate/);
  assert.equal(boughtLine(s), "38 supplier invoices. 38 matched the latest outside estimate at the same quantity. Median absolute error was 31% across 25 parts. Supplier records stay outside machine calibration.");
  const lead = calibrationLead({ parts: 0, min_parts: 8, min_per_method: 3, enough: false, processes: [], bought_excluded: 38 }, false);
  assert.match(lead, /38 supplier records stay outside machine calibration/);
});

test("a supplier quote cannot be described as an invoice, a payment or a model validation", async () => {
  const { boughtLine } = await import("./words.ts");
  const sample = summary(0, { quoted: { population: "Quotes", actuals: 7, compared: 4, not_compared: 3, parts: 2, enough: false, cost: stats(4, 2) } });
  const words = boughtLine(sample) ?? "";
  assert.match(words, /7 supplier quotes/);
  assert.doesNotMatch(words, /invoice|paid|fair picture|validated/i);
});

test("excluded supplier source types remain distinct from paid amounts and from machine adjustments", async () => {
  const { boughtLine } = await import("./words.ts");
  const summary = { supplier_excluded: { invoice: 2, quote: 1 } } as unknown as Summary;
  assert.equal(boughtLine(summary), "2 unverified supplier invoices excluded from summary figures. 1 unverified supplier quote excluded from summary figures. Supplier records stay outside machine calibration.");
});
