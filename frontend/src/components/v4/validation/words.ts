/**
 * The words for "checked against your real numbers": one line per actual, the
 * summary with its honest thresholds, and what a calibration would change.
 * Pure, so it runs under `node --test`.
 */
import { MIN_REAL_RECORDS as MIN_PARTS, MIN_HELD_OUT as MIN_PER_METHOD } from "../calibration-limits.ts";
import { measuredNumber, quotedDollars } from "../measurements.ts";
import { processLabel, processName } from "../process-names.ts";
import type { Comparison, FactorEntry, HourLine, Metric, Proposal, Stats, Summary } from "./api.ts";

const MINUS = "−";

export function trim(n: number, digits = 1): string {
  const s = n.toFixed(digits);
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
}

/** 0.0015 → "5 s", 0.42 → "25 min", 4.1 → "4.1 h", 1234 → "1,234 h". */
export function hoursWord(h: number | null | undefined): string {
  if (h == null || !Number.isFinite(h)) return "—";
  if (h * 3600 < 1) return `${measuredNumber(h * 3600)} s`;
  if (h * 60 < 1) return `${Math.round(h * 3600)} s`;
  if (h < 1) return `${trim(h * 60, h * 60 < 10 ? 1 : 0)} min`;
  if (h < 100) return `${trim(h, 1)} h`;
  return `${Math.round(h).toLocaleString("en-US")} h`;
}

export function moneyWord(v: number | null | undefined): string {
  return v == null ? "—" : quotedDollars(v).replace(/^-/, MINUS);
}

/** +7.3 → "+7%", -12.4 → "−12%", 0.2 → "0%". */
export function pctWord(p: number | null | undefined): string {
  if (p == null || !Number.isFinite(p)) return "—";
  const r = Math.round(p);
  if (r === 0) return "0%";
  return `${r > 0 ? "+" : MINUS}${Math.abs(r)}%`;
}

/** A median error by size: 13.6 → "14%". */
export function absPct(p: number | null | undefined): string {
  if (p == null || !Number.isFinite(p)) return "—";
  return `${Math.round(Math.abs(p))}%`;
}

export function metricValue(kind: "hours" | "cost", v: number | null | undefined): string {
  return kind === "hours" ? hoursWord(v) : moneyWord(v);
}

/** Keep the invoice intact even when the comparison uses rounded operands. */
export function metricWords(kind: "hours" | "cost", m: Metric) {
  const shown = m.shown;
  const actual = kind === "hours" && shown ? shown.actual : metricValue(kind, m.actual);
  const estimate = kind === "hours" && shown ? shown.estimate : metricValue(kind, m.estimate);
  const error = shown?.error ?? pctWord(m.error_pct);
  const formula = shown?.formula && (actual !== shown.actual || estimate !== shown.estimate)
    ? `Using rounded amounts · ${shown.formula}` : shown?.formula;
  return { actual, estimate, error, formula };
}

/** "Your actual: 4.1 h, ScaleCAD 4.4 h (+7%)". */
export function actualLine(kind: "hours" | "cost", m: Metric): string {
  const each = kind === "cost" ? " each" : "";
  const { actual, estimate, error } = metricWords(kind, m);
  return `Your actual: ${actual}${each}, ScaleCAD ${estimate} (${error})`;
}

/** Inside / outside the range ScaleCAD stated, with that range. */
export function rangeWord(kind: "hours" | "cost", m: Metric): string | null {
  if (m.inside == null || m.low == null || m.high == null) return null;
  const r = `${metricValue(kind, m.low)}–${metricValue(kind, m.high)}`;
  return m.inside ? `Inside ScaleCAD’s range, ${r}` : `Outside ScaleCAD’s range, ${r}`;
}

export function partsWord(n: number): string {
  return `${n} ${n === 1 ? "part" : "parts"}`;
}

export function boughtLine(s: Summary | null): string | null {
  const lines: string[] = [];
  for (const [row, name] of [[s?.bought, "invoice"], [s?.quoted, "quote"]] as const) {
    if (!row?.actuals) continue;
    const label = `${row.actuals} supplier ${name}${row.actuals === 1 ? "" : "s"}`;
    const basis = s?.record_basis === "run" ? "this run’s outside estimate" : "the latest outside estimate";
    const matches = `${row.compared} matched ${basis} at the same quantity`;
    const errors = row.enough ? ` Median absolute error was ${absPct(row.cost.median_abs_pct)} across ${partsWord(row.parts)}.` : "";
    lines.push(`${label}. ${matches}.${errors}`);
  }
  for (const name of ["invoice", "quote"] as const) {
    const count = s?.supplier_excluded?.[name];
    if (count) lines.push(`${count} unverified supplier ${name}${count === 1 ? "" : "s"} excluded from summary figures.`);
  }
  return lines.length ? lines.join(" ") + " Supplier records stay outside machine calibration." : null;
}

export function summaryLine(s: Summary | null): string {
  if (!s) return "";
  if (s.parts === 0) {
    if ((s.bought?.actuals || s.quoted?.actuals) && !s.actuals) return "No job you made in-house is logged yet, so how close ScaleCAD’s in-house estimates are isn’t known. See the supplier records below.";
    if (s.actuals > 0) return `${s.actuals} ${s.actuals === 1 ? "actual" : "actuals"} matched, none comparable with ScaleCAD’s estimates yet.`;
    return s.test ? "All matching rows are excluded from the summary." : "No actuals matched to your parts yet.";
  }
  if (!s.enough) {
    return `${partsWord(s.parts)} with actuals. Comparisons start at ${s.min_parts} parts.`;
  }
  const bits: string[] = [];
  if (s.hours.n) bits.push(`machine hours ${absPct(s.hours.median_abs_pct)}`);
  if (s.cost.n) bits.push(`cost ${absPct(s.cost.median_abs_pct)}`);
  const basis = s.record_basis === "run" ? "the estimates saved for this run" : "the latest estimates";
  return `Median absolute error on ${partsWord(s.parts)} — ${bits.join(", ")}. These comparisons use ${basis}.`;
}

/** "Median 14% on 9 parts · worst +38% · 8 of 9 inside ScaleCAD's range". */
export function statsLine(st: Stats): string {
  if (!st.n) return "No actuals";
  const bits = [`Median ${absPct(st.median_abs_pct)} on ${partsWord(st.parts)}`, `worst ${pctWord(st.worst_pct)}`];
  if (st.with_range) bits.push(`${st.inside} of ${st.with_range} inside ScaleCAD’s range`);
  return bits.join(" · ");
}

/** Which way ScaleCAD leans for a method: "ScaleCAD runs 9% high". */
export function leanWord(st: Stats): string | null {
  if (!st.n || st.median_pct == null || Math.abs(st.median_pct) < 1) return null;
  return `ScaleCAD runs ${absPct(st.median_pct)} ${st.median_pct > 0 ? "high" : "low"}`;
}

export function basisWord(b: string | null | undefined): string {
  switch (b) {
    case "file_hash":
      return "file hash";
    case "part_number":
      return "part number";
    case "file_name":
      return "file name";
    case "chosen":
      return "chosen by you";
    default:
      return "";
  }
}

/* ------------------------------------------------------------------ */
/*  Calibration                                                        */
/* ------------------------------------------------------------------ */

function lowerMethod(process: string): string {
  const n = processName(process);
  return /^[A-Z][a-z]/.test(n) ? n[0].toLowerCase() + n.slice(1) : n;
}

/** "Your 3-axis milling runs 12% faster than ScaleCAD's typical estimate". */
export function changeWord(process: string, kind: "hours" | "cost", factor: number): string {
  const d = Math.round(Math.abs(factor - 1) * 100);
  const m = lowerMethod(process);
  if (kind === "hours") return factor < 1 ? `Your ${m} runs ${d}% faster than ScaleCAD’s typical estimate` : `Your ${m} takes ${d}% longer than ScaleCAD’s typical estimate`;
  return factor < 1 ? `Your ${m} costs ${d}% less than ScaleCAD’s estimate` : `Your ${m} costs ${d}% more than ScaleCAD’s estimate`;
}

/**
 * The calibration's lead line for the state it's in (ce-12): no matched actuals,
 * matched but too few (with each method's count against what it needs), or what to change.
 */
export function calibrationLead(p: Proposal, hasOffer: boolean): string {
  if (!p.processes.length && p.bought_excluded)
    return `${p.bought_excluded} supplier ${p.bought_excluded === 1 ? "record stays" : "records stay"} outside machine calibration. Log an in-house job to calculate a change.`;
  if (!p.processes.length) return "Nothing to calibrate yet: no actual matches a checked part. Log a job against a part, or import actuals with a file name or part number.";
  if (!p.enough) {
    const counts = p.processes.map((x) => `${methodWord(x.process)} has ${Math.max(x.hours.n, x.cost.n)}`).join(", ");
    return `${partsWord(p.parts)} with actuals. A calibration needs ${p.min_parts} parts or more, and ${p.min_per_method} actuals for each method it changes (${counts}).`;
  }
  return hasOffer
    ? "What your actuals say ScaleCAD should change. Each figure is checked part by part: the part’s own actual never grades the factor fitted on it."
    : "Your actuals don’t support a change for any method right now.";
}

/** 0.8796 → "−12% (× 0.88)". */
export function factorWord(f: number): string {
  return `${pctWord((f - 1) * 100)} (× ${trim(f, 2)})`;
}

/** "Median error 14% now, 2% with it. Each part checked with a factor fitted on your other parts." */
export function effectWord(e: FactorEntry): string | null {
  if (e.before_pct == null || e.after_pct == null) return null;
  return `Median error ${absPct(e.before_pct)} now, ${absPct(e.after_pct)} with it, on ${partsWord(e.parts)}.`;
}

/** Why a method has no change to apply, in plain words. */
export function whyNot(e: FactorEntry, kind: "hours" | "cost", orgParts: number, minParts = MIN_PARTS): string {
  const what = kind === "hours" ? "machine hours" : "costs";
  switch (e.why) {
    case "few":
    case "none":
      return `${e.n} ${e.n === 1 ? "actual" : "actuals"} with ${what}; ${MIN_PER_METHOD} or more are needed for this method.`;
    case "out_of_range":
      return e.factor != null && e.factor > 1
        ? `Your ${what} are ${trim(e.factor, 1)}× ScaleCAD’s. Check the column is per part, not for the whole order, and in the right unit.`
        : `Your ${what} are ${trim(1 / (e.factor || 1), 1)}× lower than ScaleCAD’s. Check the column is per part and in the right unit.`;
    case "no_change":
      return `Within 3% of your actuals: nothing to change.`;
    case "no_better":
      return `One factor wouldn’t make ScaleCAD more accurate here: your actuals vary more than they lean one way.`;
    case "org_few":
      return `${minParts} parts with actuals are needed before a calibration is applied; you have ${orgParts}.`;
    default:
      return "";
  }
}

export function methodWord(process: string | null | undefined): string {
  return process ? processLabel(process) : "No method";
}

/** The comparisons a part page shows, newest first, real before test. */
export function partLines(rows: Comparison[]): { kind: "hours" | "cost"; text: string; range: string | null; row: Comparison }[] {
  const out: { kind: "hours" | "cost"; text: string; range: string | null; row: Comparison }[] = [];
  for (const r of [...rows].sort((a, b) => Number(a.test) - Number(b.test))) {
    if (r.hours) out.push({ kind: "hours", text: actualLine("hours", r.hours), range: rangeWord("hours", r.hours), row: r });
    if (r.cost) out.push({ kind: "cost", text: actualLine("cost", r.cost), range: rangeWord("cost", r.cost), row: r });
  }
  return out;
}

/** One setup, labor or inspection line of an actual: "Labor a part: yours 24.00 min, ScaleCAD 30.00 min · 30.00 min ÷ 24.00 min − 1 = +25.0%". */
export function hourLineWord(l: HourLine): string {
  if (!l.shown?.formula) return `${l.label}: yours ${hoursWord(l.actual)}${l.note ? ` · ${l.note}` : ""}`;
  return `${l.label}: yours ${l.shown.actual}, ScaleCAD ${l.shown.estimate} · ${l.shown.formula}`;
}

/** Which rates the compared costs were priced at, and the rows left out for older rates. */
export function ratesWord(s: Summary | null): string | null {
  if (!s) return null;
  const bits: string[] = [];
  const cards = s.rates_priced ?? [];
  if (cards.length === 1) bits.push(`Costs compared at ${cards[0] ? `your rates v${cards[0]}` : "typical rates (v0)"}.`);
  else if (cards.length > 1) bits.push(`Costs compared at rates ${cards.map((v) => `v${v}`).join(", ")}.`);
  const x = s.rates_excluded ?? 0;
  if (x) bits.push(`${x} ${x === 1 ? "cost isn’t" : "costs aren’t"} graded: ${x === 1 ? "its record was" : "their records were"} priced before your current rates. Re-check ${x === 1 ? "that part" : "those parts"} to compare.`);
  return bits.length ? bits.join(" ") : null;
}

/** "3-axis milling, 25 parts, job J-118, 14 Mar 2026". */
export function contextLine(r: Comparison): string {
  const bits = [methodWord(r.process)];
  if (r.quantity) bits.push(`${r.quantity.toLocaleString("en-US")} ${r.quantity === 1 ? "part" : "parts"}`);
  if (r.machine) bits.push(`on ${r.machine}`);
  if (r.reference && !/STAND-IN/i.test(r.reference)) bits.push(r.reference);
  if (r.date) bits.push(dateWord(r.date));
  if (r.test) bits.push(r.kind === "bought" ? "excluded from summary" : "test numbers");
  return bits.join(" · ");
}

export function dateWord(iso: string | null | undefined): string {
  if (!iso) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${Number(m[3])} ${months[Number(m[2]) - 1]} ${m[1]}`;
}
