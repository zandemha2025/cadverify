/**
 * Workbench derivations (boards F3 and F5 to F9). Every number here is read off
 * the engine's own report (`POST /validate/cost` or a saved cost decision) and
 * the DFM analysis (`POST /validate` or a saved analysis). The quantity slider
 * reads between costed quantities with the app's breakeven curves and says it
 * is approximate; nothing else is estimated here, and a missing field stays
 * missing ("—"), never zero.
 *
 * Pure and import-light (relative imports with extensions) so it unit-tests
 * under `node --test`.
 */
import type {
  CostAssumption,
  CostDecisionSummary,
  CostDriver,
  CostEstimate,
  CostOptions,
  CostReport,
  FeatureInfo,
  Issue,
  ShopProfileInfo,
  ValidationResult,
} from "@/lib/api";
import { deriveBreakeven, readyAt, recommendAt, unitCostAt, type Breakeven, type ProcessCurve } from "../../../lib/breakeven.ts";
import { flattenIssues, issueProcesses } from "../../../lib/dfm-scope.ts";
import { estimateInterval } from "../../../lib/cost-range.ts";
import { parseCalibration } from "../../../lib/cost-views.ts";
import { DEFAULT_COST_OPTIONS, materialFromSelect } from "../../../lib/cost-options.ts";
import { declaredMaterial } from "../part/material-choice.ts";
import { jobShopComparison } from "../part/cost-selection.ts";
import { finishedRows, gradeKey, hasFinishedPrice, readyToMake, recommendedEstimate, supportsPick, toolingCrossover } from "../part/operation-coverage.ts";
import { openingQty } from "../part/model.ts";
import { ROUNDING_KEY, footLines, foldedTooling, roundingWords } from "../../../lib/cost-lines.ts";
import {
  assumptionName,
  assumptionValue,
  findingTitle,
  inSentence,
  lineName,
  materialName,
  methodName,
  money,
  qtyListText,
  qtyText,
} from "./words.ts";

/* ------------------------------------------------------------------ */
/*  Costing options (F9 sheet, F5 Adjust inputs)                       */
/* ------------------------------------------------------------------ */

export interface FormDraft {
  qty: string;
  mat: string;
  reg: string;
  units: "mm" | "inch";
  cx: string;
  cav: string;
}

export const DEFAULT_FORM = optionsToForm(DEFAULT_COST_OPTIONS);

export const QTY_RULE = "Use 1 to 6 whole numbers from 1 to 10,000,000, separated by commas.";
export const CAV_RULE = "Enter a whole number, 1 or more.";

export function qtyParts(raw: string): string[] {
  return String(raw).split(",").map((s) => s.trim()).filter(Boolean);
}

/** Same rule as the server: 1 to 6 whole numbers, each 1 to 10,000,000. */
export function qtyProblem(raw: string): string | null {
  const parts = qtyParts(raw);
  if (parts.length < 1 || parts.length > 6) return QTY_RULE;
  if (parts.some((s) => !/^\d+$/.test(s) || Number(s) < 1 || Number(s) > 10_000_000)) return QTY_RULE;
  return null;
}

export function cavProblem(raw: string): string | null {
  const s = String(raw).trim();
  return /^\d+$/.test(s) && Number(s) >= 1 && Number.isSafeInteger(Number(s)) ? null : CAV_RULE;
}

export function formProblem(form: FormDraft): string | null {
  return qtyProblem(form.qty) ?? cavProblem(form.cav);
}

/** Draft → request options. Keeps the bound shop and overrides from `base`. */
export function formToOptions(form: FormDraft, base?: Pick<CostOptions, "shop" | "overrides"> | null): CostOptions {
  return {
    qty: qtyParts(form.qty).map((s) => String(Number(s))).join(","),
    region: form.reg,
    cavities: Math.max(1, Math.round(Number(form.cav) || 1)),
    complexity: form.cx,
    material_class: materialFromSelect(form.mat),
    units: form.units,
    shop: base?.shop ?? null,
    overrides: { ...(base?.overrides ?? {}) },
  };
}

export function optionsToForm(opts: CostOptions): FormDraft {
  return {
    qty: qtyParts(opts.qty).join(", "),
    mat: opts.material_class ?? "auto",
    reg: opts.region || "auto",
    units: opts.units,
    cx: opts.complexity,
    cav: String(opts.cavities),
  };
}

export function sameForm(a: FormDraft, b: FormDraft): boolean {
  return (
    qtyParts(a.qty).map(Number).join(",") === qtyParts(b.qty).map(Number).join(",") &&
    a.mat === b.mat && a.reg === b.reg && a.units === b.units && a.cx === b.cx && String(Number(a.cav)) === String(Number(b.cav))
  );
}

/**
 * The inputs behind a saved report, read off the report itself: its quantities,
 * declared material, the complexity and cavity assumptions, the bound shop (from
 * the calibration note) and the region multiplier's own source line. Overrides
 * can't be recovered from a saved report, so they start empty.
 */
export function optionsFromReport(report: CostReport, shops: readonly ShopProfileInfo[], units: "mm" | "inch" = "mm"): CostOptions {
  const asm = new Map((report.assumptions ?? []).map((a) => [a.name, a] as const));
  const cx = asm.get("complexity")?.unit;
  const cav = asm.get("n_cavities")?.value;
  const cal = parseCalibration(report);
  const shop = cal.shopName ? shops.find((s) => s.name === cal.shopName)?.id ?? null : null;
  const regionSrc = asm.get("region_labor")?.source ?? "";
  const region = /region ([A-Z]{2})\b/.exec(regionSrc)?.[1] ?? null;
  return {
    qty: (report.quantities?.length ? report.quantities : [50, 5000]).join(","),
    region: shop || !region || region === "US" ? "auto" : region,
    cavities: cav && cav >= 1 ? Math.round(cav) : 1,
    complexity: cx && ["simple", "moderate", "complex", "very_complex"].includes(cx) ? cx : "moderate",
    material_class: declaredMaterial(report) ?? null,
    units,
    shop,
    overrides: {},
  };
}

/* ------------------------------------------------------------------ */
/*  Quantity scale (F5 slider, log 1 to a whole decade)                */
/* ------------------------------------------------------------------ */

export function scaleMax(be: Breakeven | null): number {
  const top = Math.max(10, be?.qtyMax ?? 10000);
  return 10 ** Math.ceil(Math.log10(top) - 1e-9);
}

/** Slider position 0..1000 → quantity on a log scale from 1 to `max`. */
export function posToQ(pos: number, max: number): number {
  const p = Math.min(1000, Math.max(0, pos));
  return Math.max(1, Math.round(Math.exp((Math.log(max) * p) / 1000)));
}

export function qToPos(q: number, max: number): number {
  const v = Math.min(max, Math.max(1, q));
  return Math.round((Math.log(v) / Math.log(max)) * 1000);
}

export function decadeTicks(max: number): number[] {
  const out: number[] = [];
  for (let v = 1; v <= max * 1.0001; v *= 10) out.push(Math.round(v));
  return out;
}

/**
 * The quantity the breakdown opens at: the part page's own (part/model.ts openingQty: 10, else the
 * first priced quantity of 10 or more, else the largest), never the crossover or 10,000 by itself (ce-19).
 */
export function defaultQty(report: CostReport): number {
  const qs = [...(report.quantities?.length ? report.quantities : [1])].sort((a, b) => a - b);
  return openingQty(qs, null);
}

/** All tabs read the same committed selection, including after Back and Forward. */
export function displayQty(report: CostReport, param: string | null) {
  const requested = Number(param);
  return Number.isSafeInteger(requested) && requested > 0 ? requested : defaultQty(report);
}

/* ------------------------------------------------------------------ */
/*  The decision at a quantity (F5)                                    */
/* ------------------------------------------------------------------ */

export function costedQtys(report: CostReport): number[] {
  const quantities = new Set<number>();
  for (const row of finishedRows(report).values()) if (row) quantities.add(row.quantity);
  return [...quantities].sort((a, b) => a - b);
}

/** The costed quantity nearest `q` on a log scale. */
export function nearestQty(qs: readonly number[], q: number): number | null {
  if (!qs.length) return null;
  return qs.reduce((best, x) => (Math.abs(Math.log(x) - Math.log(q)) < Math.abs(Math.log(best) - Math.log(q)) ? x : best), qs[0]);
}

/** Only an entry without a quantity can start at the closest available size. */
export function breakdownQuantity(qs: readonly number[], param: string | null, initial: number | null): number | null {
  if (param === null) return nearestQty(qs, initial ?? qs[0] ?? 1);
  const q = Number(param);
  return Number.isSafeInteger(q) && q > 0 && String(q) === param && qs.includes(q) ? q : null;
}

export function estimateFor(report: CostReport, process: string, qty: number, material?: string | null): CostEstimate | null {
  const rows = [...finishedRows(report).values()].filter((e): e is CostEstimate => !!e && e.process === process && (!material || e.material === material));
  const exact = rows.filter((e) => e.quantity === qty);
  if (!exact.length && report.estimates.some((e) => e.process === process && e.quantity === qty)) return null;
  const pool = exact.length ? exact : rows;
  if (!pool.length) return null;
  const near = nearestQty([...new Set(pool.map((e) => e.quantity))], qty);
  const atNear = pool.filter((e) => e.quantity === near);
  return atNear.reduce((a, b) => (b.unit_cost_usd < a.unit_cost_usd ? b : a), atNear[0]);
}

export function compactRange(e: CostEstimate | null) {
  const { band, lo, hi } = estimateInterval(e);
  if (lo == null || hi == null) return null;
  return band != null ? `±${band}%` : `${money(lo)}–${money(hi)}`;
}

export function rangePosition(lo: number, hi: number, price: number) {
  if (hi <= lo || price < lo || price > hi) return null;
  return `${100 * (price - lo) / (hi - lo)}%`;
}

export interface CostAtRow {
  process: string;
  name: string;
  material: string;
  unit: number;
  ready: boolean;
  pick: boolean;
  tag: "Pick" | "Ready" | "Redesign";
  chip: "c-ok" | "c-unk" | "c-warn";
}

export function costsAt(be: Breakeven, q: number): CostAtRow[] {
  const rec = recommendAt(be, q);
  return be.curves
    .map((c) => ({ c, u: unitCostAt(c, q) }))
    .filter((x) => Number.isFinite(x.u))
    .sort((a, b) => a.u - b.u)
    .map(({ c, u }) => {
      const pick = !!rec && rec.curve === c;
      const ready = readyAt(c, q);
      return {
        process: c.process,
        name: methodName(c.process),
        material: c.material,
        unit: u,
        ready,
        pick,
        tag: pick ? "Pick" : ready ? "Ready" : "Redesign",
        chip: pick ? (ready ? "c-ok" : "c-warn") : ready ? "c-unk" : "c-warn",
      };
    });
}

export interface DecisionAt {
  curve: ProcessCurve;
  inHouse: boolean;
  jobShop: NonNullable<ReturnType<typeof jobShopComparison>>["price"];
  name: string;
  ready: boolean;
  unit: number;
  exact: boolean;
  estimate: CostEstimate | null;
  band: number | null;
  basis: string | null;
  lo: number | null;
  hi: number | null;
  leadLo: number | null;
  leadHi: number | null;
}

type Grade = Pick<CostEstimate, "process" | "material">;

function selectedAt(be: Breakeven, q: number, grade: Grade) {
  const curve = be.curves.find(c => c.process === grade.process && c.material === grade.material);
  if (!curve) return null;
  const unitCost = unitCostAt(curve, q);
  return Number.isFinite(unitCost) ? { curve, unitCost, dfmReady: readyAt(curve, q) } : null;
}

export function decisionAt(report: CostReport, be: Breakeven, q: number, grade?: Grade | null): DecisionAt | null {
  const rec = grade ? selectedAt(be, q, grade) : recommendAt(be, q);
  if (!rec) return null;
  const estimate = estimateFor(report, rec.curve.process, q, rec.curve.material);
  const exact = estimate?.quantity === q && estimate.unit_cost_usd === rec.unitCost;
  const twin = jobShopComparison(report, q);
  const inHouse = !!twin?.matches(rec.curve);
  return {
    curve: rec.curve,
    inHouse,
    jobShop: inHouse && twin ? twin.price : null,
    name: methodName(rec.curve.process),
    ready: rec.dfmReady,
    unit: rec.unitCost,
    exact,
    estimate,
    ...estimateInterval(estimate, rec.unitCost, exact),
    leadLo: estimate?.lead_time?.low_days ?? null,
    leadHi: estimate?.lead_time?.high_days ?? null,
  };
}

export function crossText(report: CostReport): string {
  const x = toolingCrossover(report);
  return x && Number.isFinite(x) ? `Tooling pays off near ${qtyText(x)}` : "No tooling crossover";
}

/** "114852 sidewall faces (100.0% of sidewall area) below 5.0° draft for forging." → plain words. */
export function blockerSentence(text: string | null | undefined): string {
  const t = (text ?? "").trim();
  const m = /([0-9]+) sidewall faces \(([0-9.]+)% of sidewall area\) below ([0-9.]+)° draft/.exec(t);
  if (!m) return t;
  const share = Number(m[2]) >= 100 ? "Every sidewall" : `${m[2]}% of the sidewall area`;
  // The engine counts mesh triangles here, not the faces a CAD tool shows (de-03).
  return `${share} is under ${Number(m[3])}° draft (${Number(m[1]).toLocaleString("en-US")} mesh triangles).`;
}

export function redesignNote(report: CostReport): { process: string; title: string; text: string; code: string | null } | null {
  const dec = report.decision;
  if (!dec?.tooling_process || dec.tooling_dfm_ready !== false) return null;
  const rows = report.estimates.filter((e) => e.process === dec.tooling_process);
  const est = rows.find((e) => !e.environment_excluded && e.dfm_blockers?.length);
  const blocker = est?.dfm_blockers?.[0] ?? report.engine_feasibility.find((f) => f.process === dec.tooling_process)?.blockers?.[0];
  const price = rows.some(hasFinishedPrice) ? "Its cost is for a redesigned part, not a quote." : "No finished price is available.";
  return {
    process: dec.tooling_process,
    title: `${methodName(dec.tooling_process)} needs a design change first`,
    text: `${blocker ? blockerSentence(blocker) + " " : ""}${price}`,
    code: est?.dfm_blocker_details?.[0]?.code ?? null,
  };
}

/** The engine's crossover reading, in the Workbench's method names. */
export function crossoverSentence(report: CostReport): string {
  const dec = report.decision;
  if (!dec) return "";
  const procs = [...new Set(Object.entries(dec.recommendation ?? {})
    .filter(([q, r]) => r && supportsPick(report, Number(q), r))
    .map(([, r]) => r.process))];
  if (!procs.length) return "No finished recommendation is available.";
  const head = procs.length === 1
    ? `${methodName(procs[0])} is the lowest-cost no-tooling route at the costed quantities.`
    : "The lowest-cost no-tooling route varies by quantity.";
  const crossover = toolingCrossover(report);
  if (crossover == null || !dec.tooling_process) return `${head} No tooling crossover is identified.`;
  return `${head} ${methodName(dec.tooling_process)} pays off near ${qtyText(crossover)}${dec.tooling_dfm_ready ? "." : ", after a redesign."}`;
}

/* ------------------------------------------------------------------ */
/*  Cost-by-quantity chart (F5)                                        */
/* ------------------------------------------------------------------ */

export interface ChartModel {
  grid: string;
  others: string;
  notReady: string;
  rec: string;
  recDots: string;
  qLine: string;
  qx: number;
  qAnchor: "start" | "middle" | "end";
  xTicks: { x: number; label: string; anchor: "start" | "middle" | "end" }[];
  yTicks: { y: number; label: string }[];
  aria: string;
  notReadyNames: string[];
}

function dollarTick(v: number): string {
  if (v >= 1) return `$${Math.round(v).toLocaleString("en-US")}`;
  return `$${+v.toFixed(4)}`;
}

/** Chart viewBox: `width` × CHART_H (drawn at its pixel width so labels stay legible). Log x (1 to `max`); log y over the curves' decades. */
export const CHART_H = 258;

export function chartModel(be: Breakeven, q: number, recProcess: string | null, max: number, width = 880, material?: string): ChartModel {
  const X0 = 56, X1 = width - 8, Y0 = 230, Y1 = 22;
  const lmax = Math.log10(max);
  const X = (v: number) => X0 + (Math.log10(Math.max(1, v)) / lmax) * (X1 - X0);
  const ticks = new Set<number>();
  for (let i = 0; i <= 60; i++) ticks.add(10 ** ((lmax * i) / 60));
  for (const c of be.curves) for (const n of c.excludedQuantities ?? []) if (n >= 1 && n <= max) ticks.add(n);
  const samples = [...ticks].sort((a, b) => a - b);
  let lo = Infinity, hi = -Infinity;
  for (const c of be.curves) {
    for (const s of samples) {
      const u = unitCostAt(c, s);
      if (Number.isFinite(u) && u > 0) {
        lo = Math.min(lo, u);
        hi = Math.max(hi, u);
      }
    }
  }
  if (!Number.isFinite(lo)) { lo = 1; hi = 10; }
  let ylo = Math.floor(Math.log10(lo));
  let yhi = Math.ceil(Math.log10(hi));
  if (yhi - ylo < 1) yhi = ylo + 1;
  if (yhi - ylo > 6) ylo = yhi - 6;
  const Y = (u: number) => {
    const l = Math.log10(Math.max(10 ** ylo, Math.min(10 ** yhi, u)));
    return Y0 - ((l - ylo) / (yhi - ylo)) * (Y0 - Y1);
  };
  const path = (c: ProcessCurve) => {
    let pen = "M";
    return samples.map((s) => {
      const unit = unitCostAt(c, s);
      if (!Number.isFinite(unit)) {
        pen = "M";
        return "";
      }
      const segment = `${pen}${X(s).toFixed(1)} ${Y(unit).toFixed(1)}`;
      pen = "L";
      return segment;
    }).join(" ");
  };
  const best = recommendAt(be, q)?.curve;
  const rec = recProcess && material ? selectedAt(be, q, { process: recProcess, material })?.curve ?? null
    : best && best.process === recProcess ? best
    : be.curves.find(c => c.process === recProcess && Number.isFinite(unitCostAt(c, q))) ?? null;
  const grade = rec && be.curves.some(c => c !== rec && c.process === rec.process) ? " · " + rec.material : "";
  const xs = decadeTicks(max);
  const ys: number[] = [];
  for (let d = ylo; d <= yhi; d++) ys.push(10 ** d);
  const grid = [
    ...xs.map((v) => `M${X(v).toFixed(1)} ${Y1} L${X(v).toFixed(1)} ${Y0}`),
    ...ys.map((v) => `M${X0} ${Y(v).toFixed(1)} L${X1} ${Y(v).toFixed(1)}`),
  ].join(" ");
  const qx = X(q);
  const others = be.curves.filter((c) => c !== rec && readyAt(c, q));
  const notReady = be.curves.filter((c) => c !== rec && !readyAt(c, q));
  const at = rec ? unitCostAt(rec, q) : null;
  return {
    grid,
    others: others.map(path).join(" "),
    notReady: notReady.map(path).join(" "),
    rec: rec ? path(rec) : "",
    recDots: rec ? rec.points.map((p) => `M${X(p.qty).toFixed(1)} ${Y(p.unit).toFixed(1)} l0.01 0`).join(" ") : "",
    qLine: `M${qx.toFixed(1)} ${Y1} L${qx.toFixed(1)} ${Y0}`,
    qx,
    qAnchor: qx > X1 - 70 ? "end" : qx < X0 + 34 ? "start" : "middle",
    xTicks: xs.map((v, i) => ({ x: X(v), label: qtyText(v), anchor: i === 0 ? "start" : i === xs.length - 1 ? "end" : "middle" })),
    yTicks: ys.map((v) => ({ y: Y(v) - 4, label: dollarTick(v) })),
    aria: `Cost each from 1 to ${qtyText(max)} parts for ${be.curves.length} methods.${rec && at != null ? ` At ${qtyText(q)}: ${methodName(rec.process)}${grade} ${money(at)}.` : ""}`,
    notReadyNames: notReady.map((c) => methodName(c.process)),
  };
}

/* ------------------------------------------------------------------ */
/*  Findings (F6)                                                      */
/* ------------------------------------------------------------------ */

export type FindingKind = "thin" | "support" | "reach" | "draft" | "none";
export type Sev = "error" | "warning" | "info";

export interface FindingRow {
  key: string;
  issue: Issue;
  faces: number[];
  processes: string[];
  sev: Sev;
  title: string;
  sub: string;
  localized: boolean;
  kind: FindingKind;
  /** each method's own required value, when the engine states one */
  needs: { process: string; issue: Issue }[];
  /** the flattened issue keys this row stands for */
  members: string[];
}

const KIND_BY_CODE: Record<string, FindingKind> = {
  INSUFFICIENT_DRAFT: "draft",
  SETUP_ACCESS_UNVERIFIED: "reach",
  UNDERCUT: "reach",
  TOOL_ACCESS: "reach",
  RESIDUAL_STRESS_RISK: "support",
  CUPPING_RISK: "support",
  OVERHANG: "support",
  SUPPORT_REQUIRED: "support",
  THIN_WALL: "thin",
  THIN_WALL_MOLDING: "thin",
};

export function findingKind(issue: Pick<Issue, "code" | "severity">, localized: boolean): FindingKind {
  if (!localized) return "none";
  const k = KIND_BY_CODE[issue.code];
  if (k) return k;
  if (/DRAFT/.test(issue.code)) return "draft";
  if (/OVERHANG|SUPPORT/.test(issue.code)) return "support";
  if (/THIN/.test(issue.code)) return "thin";
  return issue.severity === "error" ? "thin" : "reach";
}

function sevOf(s: string): Sev {
  return s === "error" || s === "critical" || s === "fail" ? "error" : s === "warning" || s === "warn" ? "warning" : "info";
}

function procList(names: string[]): string {
  return names.length > 3 ? `${names.slice(0, 3).join(", ")} +${names.length - 3}` : names.join(", ");
}

/**
 * One row per finding, processes attached: required fixes first, then
 * advisory, then notes. Rows with the same code and severity on the same faces
 * merge (the engine words them per method); each method's own required value
 * is kept in `needs`.
 */
export function findingRows(v: ValidationResult | null): FindingRow[] {
  if (!v) return [];
  const rank: Record<Sev, number> = { error: 0, warning: 1, info: 2 };
  const merged = new Map<string, FindingRow>();
  const order: FindingRow[] = [];
  for (const row of flattenIssues(v)) {
    const issue = row.issue;
    const sev = sevOf(issue.severity);
    const processes = [...issueProcesses(row)];
    const localized = row.faces.length > 0 || !!issue.region_center;
    const sig = `${issue.code}|${sev}|${issue.region_center?.join(",") ?? ""}|${row.faces.join(",")}`;
    const need = issue.required_value != null ? processes.map((p) => ({ process: p, issue })) : [];
    const hit = merged.get(sig);
    if (hit) {
      for (const p of processes) if (!hit.processes.includes(p)) hit.processes.push(p);
      hit.needs.push(...need);
      hit.members.push(row.key);
      hit.sub = hit.processes.length ? procList(hit.processes.map(methodName)) : "Every method";
      continue;
    }
    const r: FindingRow = {
      key: row.key,
      issue,
      faces: row.faces,
      processes,
      sev,
      title: findingTitleFor(issue),
      sub: processes.length ? procList(processes.map(methodName)) : "Every method",
      localized,
      kind: findingKind(issue, localized),
      needs: need,
      members: [row.key],
    };
    merged.set(sig, r);
    order.push(r);
  }
  return order
    .map((r, i) => ({ r, i }))
    .sort((a, b) => rank[a.r.sev] - rank[b.r.sev] || a.i - b.i)
    .map(({ r }) => r);
}

export function findingTitleFor(issue: Pick<Issue, "code" | "measured_value" | "measurement_unit" | "message">): string {
  return findingTitle(issue.code, issue.measured_value ?? null, issue.measurement_unit ?? null, issue.message);
}

/** The measured / required line for the selected-finding card. */
export function measureLine(issue: Issue, fmt: (i: Issue, f?: "measured_value" | "required_value") => string): string {
  const m = issue.measured_value != null ? fmt(issue) : null;
  const r = issue.required_value != null ? fmt(issue, "required_value") : null;
  if (m && r) return `Measured ${m} · needs ${r}`;
  if (m) return `Measured ${m}`;
  if (r) return `Needs ${r}`;
  const n = issue.affected_face_count;
  if (n != null && n > 0) return `${n.toLocaleString("en-US")} mesh triangles`;
  return "";
}

/* ------------------------------------------------------------------ */
/*  All methods matrix (F6)                                            */
/* ------------------------------------------------------------------ */

export interface MethodRow {
  process: string;
  name: string;
  verdict: "pass" | "issues" | "fail";
  chip: "c-ok" | "c-warn" | "c-bad";
  chipLabel: string;
  score: number;
  cost: number | null;
  note: string;
  cls: "" | "geo-pick" | "cost-pick";
  first: { key: string | null; title: string } | null;
}

export interface Matrix {
  rows: MethodRow[];
  qty: number | null;
  costPick: string | null;
  geoPick: string | null;
  cantAsDrawn: number;
  total: number;
  foot: string | null;
}

const CHIP: Record<MethodRow["verdict"], [MethodRow["chip"], string]> = {
  pass: ["c-ok", "Ready"],
  issues: ["c-warn", "Check first"],
  fail: ["c-bad", "Can’t as drawn"],
};

export function methodMatrix(v: ValidationResult | null, report: CostReport | null, q: number | null, findings: FindingRow[]): Matrix {
  const qs = report ? costedQtys(report) : [];
  const recorded = q != null && report?.estimates.some((e) => e.quantity === q);
  const qty = recorded ? q : q != null ? nearestQty(qs, q) : qs[0] ?? null;
  const geoPick = report?.routing?.recommended_process ?? v?.best_process ?? null;
  const costAt = (process: string): number | null => {
    if (!report || qty == null) return null;
    const rows = report.estimates.filter((e) => e.process === process && e.quantity === qty && hasFinishedPrice(e));
    return rows.length ? Math.min(...rows.map((e) => e.unit_cost_usd)) : null;
  };
  const excluded = (process: string) => !!report && report.estimates.some((e) => e.process === process) &&
    report.estimates.filter((e) => e.process === process).every((e) => e.environment_excluded);
  let costPick: string | null = null;
  if (report?.decision && qty != null) {
    const pick = report.decision.recommendation?.[String(qty)];
    if (pick && recommendedEstimate(report.estimates, qty, pick)) costPick = pick.process;
  }
  const base: { process: string; verdict: MethodRow["verdict"]; score: number; n: number; firstText: string | null }[] = v
    ? v.process_scores.map((ps) => ({
        process: ps.process,
        verdict: ps.verdict,
        score: Math.round((ps.score ?? 0) * 100),
        n: ps.issues.length,
        firstText: ps.issues.find((i) => sevOf(i.severity) === "error")?.code ?? null,
      }))
    : (report?.engine_feasibility ?? []).map((f) => ({
        process: f.process,
        verdict: (f.verdict === "pass" || f.verdict === "fail" ? f.verdict : "issues") as MethodRow["verdict"],
        score: Math.round((f.score ?? 0) * 100),
        n: f.blockers?.length ?? 0,
        firstText: f.blockers?.[0] ?? null,
      }));
  const mat = report ? materialName(report.material_class).toLowerCase() : "";
  const rows: MethodRow[] = base.map((b) => {
    const cost = costAt(b.process);
    const fr = b.firstText && v ? findings.find((f) => f.sev === "error" && f.issue.code === b.firstText && f.processes.includes(b.process)) : null;
    const first = b.verdict === "fail" && b.firstText
      ? { key: fr?.key ?? null, title: fr ? fr.title : v ? findingTitle(b.firstText) : b.firstText }
      : null;
    const nText = `${b.n} finding${b.n === 1 ? "" : "s"}`;
    const note = b.process === geoPick ? `Geometry pick · ${nText}`
      : b.process === costPick && qty != null ? `Cost pick at ${qtyText(qty)} · ${nText}`
      : cost != null ? nText
      : excluded(b.process) ? "Ruled out by the service conditions"
      : report ? `Fit only · not priced${mat ? ` in ${mat}` : ""}`
      : nText;
    const [chip, chipLabel] = CHIP[b.verdict] ?? CHIP.issues;
    return {
      process: b.process,
      name: methodName(b.process),
      verdict: b.verdict,
      chip,
      chipLabel,
      score: b.score,
      cost,
      note,
      cls: b.process === geoPick ? "geo-pick" : b.process === costPick ? "cost-pick" : "",
      first,
    };
  });
  rows.sort((a, b) => Number(a.verdict === "fail") - Number(b.verdict === "fail") || b.score - a.score);
  let foot: string | null = null;
  if (costPick && geoPick && qty != null) {
    foot = costPick === geoPick
      ? `Cheapest at ${qtyText(qty)} is ${inSentence(methodName(costPick))}, which is also how the geometry reads.`
      : `Cheapest at ${qtyText(qty)} is ${inSentence(methodName(costPick))}. The geometry reads as ${inSentence(methodName(geoPick))}. Pick on intent, not only price.`;
  }
  return { rows, qty, costPick, geoPick, cantAsDrawn: rows.filter((r) => r.verdict === "fail").length, total: rows.length, foot };
}

export function featureCells(features: FeatureInfo[] | null | undefined): { n: string; label: string }[] {
  if (!features?.length) return [];
  const byKind = new Map<string, FeatureInfo[]>();
  for (const f of features) byKind.set(f.kind, [...(byKind.get(f.kind) ?? []), f]);
  const cells: { n: string; label: string }[] = [];
  for (const [kind, list] of byKind) {
    if (kind === "flat") cells.push({ n: String(list.length), label: list.length === 1 ? "Flat face" : "Flat faces" });
    else if (kind === "cylinder_hole") {
      const one = list.length === 1 ? list[0] : null;
      const size = one && one.radius != null ? ` · Ø${+(one.radius * 2).toFixed(2)}${one.depth != null ? ` × ${+one.depth.toFixed(2)}` : ""} mm` : "";
      cells.push({ n: String(list.length), label: `${list.length === 1 ? "Through hole" : "Holes"}${size}` });
    } else cells.push({ n: String(list.length), label: kind.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) });
  }
  const conf = Math.min(...features.map((f) => f.confidence).filter((c) => Number.isFinite(c)));
  if (Number.isFinite(conf)) cells.push({ n: `${Math.round(conf * 100)}%`, label: "Lowest confidence" });
  return cells;
}

/* ------------------------------------------------------------------ */
/*  Glass box (F3)                                                     */
/* ------------------------------------------------------------------ */

export type ProvKind = "file" | "shop" | "yours" | "typ";

/** Where a line or input comes from. `rateCard`: the org's published rate card version it was priced at ("Your rates v1"). */
export function provOf(p: string | null | undefined, rateCard?: number | null): { cls: string; label: string; kind: ProvKind; color: string } {
  switch (p) {
    case "MEASURED":
    case "CAD":
      return { cls: "s-file", label: "Your file", kind: "file", color: "#1F4FC4" };
    case "SHOP":
      if (rateCard != null) return { cls: "s-yours", label: `Your rates v${rateCard}`, kind: "yours", color: "#5B3FC4" };
      return { cls: "s-shop", label: "Shop", kind: "shop", color: "#0E7C86" };
    case "USER":
      return { cls: "s-yours", label: "Yours", kind: "yours", color: "#5B3FC4" };
    default:
      return { cls: "s-typ", label: "Typical", kind: "typ", color: "#9AA3AE" };
  }
}

export function driverValue(d: Pick<CostDriver, "value" | "unit">): string {
  if (d.unit === "$") return money(d.value);
  // ce-04: a whole tool is paid once, not per part; the per-part share is its own line.
  if (d.unit === "$/tool") return `${money(d.value)} once`;
  if (d.unit === "hr") {
    // A tiny part's cycle is seconds: "0.0000 h" read as no time at all.
    if (d.value > 0 && d.value < 0.01) return `${+(d.value * 3600).toPrecision(2)} s`;
    return `${+d.value.toFixed(4)} h`;
  }
  if (d.unit === "×") return `×${+d.value.toFixed(3)}`;
  if (d.unit === "parts") return `${+d.value.toFixed(2)} parts`;
  return `${+d.value.toFixed(4)} ${d.unit}`.trim();
}

export interface MethodChoice {
  process: string;
  name: string;
  material: string;
  unit: number;
  ready: boolean;
  estimate: CostEstimate;
}

/** A material change can move both the price and the range for the same process. */
export function methodsAt(report: CostReport, qty: number): MethodChoice[] {
  const choices: MethodChoice[] = [];
  for (const e of finishedRows(report).values()) {
    if (!e || e.quantity !== qty) continue;
    choices.push({ process: e.process, name: methodName(e.process), material: e.material, unit: e.unit_cost_usd, ready: readyToMake(e), estimate: e });
  }
  return choices.sort((a, b) => a.unit - b.unit);
}

/** Older links without a grade prefer a ready price for that process. */
export function breakdownChoice(options: MethodChoice[], process: string | null, material: string | null) {
  if (material !== null) return options.find(o => o.process === process && o.material === material) ?? null;
  const eligible = process === null ? options : options.filter(o => o.process === process);
  return eligible.find(o => o.ready) ?? eligible[0] ?? null;
}

/** The lines as printed, each rounded to the cent, then the Rounding line that makes them add up
 *  to the unit cost when they don't on their own (ce-01, lib/cost-lines.ts). */
export function lineRows(e: CostEstimate): { key: string; label: string; v: number; rounding?: boolean }[] {
  const f = footLines(e.line_items, e.unit_cost_usd);
  const folded = foldedTooling(e);
  const rows: { key: string; label: string; v: number; rounding?: boolean }[] = f.lines.map((l) => ({
    key: l.key,
    label: folded && l.key === "amortized_fixed" ? "Setup and tooling, spread" : lineName(l.key),
    v: l.cents / 100,
  }));
  if (f.roundingCents && f.isRounding) rows.push({ key: ROUNDING_KEY, label: "Rounding", v: f.roundingCents / 100, rounding: true });
  return rows;
}

/** The printed lines' sum, and whether it is the printed unit cost to the cent. A gap rounding
 *  can't make is never covered by a Rounding line: the sum then shows it doesn't add up. */
export function sumCheck(e: CostEstimate): { sum: number; coherent: boolean; note: string | null } {
  const f = footLines(e.line_items, e.unit_cost_usd);
  const shown = f.lines.reduce((s, l) => s + l.cents, 0) + (f.isRounding ? f.roundingCents : 0);
  return { sum: shown / 100, coherent: f.lines.length > 0 && shown === f.unitCents, note: f.roundingCents ? roundingWords(f) : null };
}

export function governance(drivers: readonly CostDriver[]) {
  const counts: Record<ProvKind, number> = { file: 0, shop: 0, yours: 0, typ: 0 };
  for (const d of drivers) counts[provOf(d.provenance, d.rate_card).kind] += 1;
  const total = drivers.length;
  const order: ProvKind[] = ["file", "shop", "yours", "typ"];
  const color: Record<ProvKind, string> = { file: "#1F4FC4", shop: "#0E7C86", yours: "#5B3FC4", typ: "#9AA3AE" };
  const label: Record<ProvKind, string> = { file: "Your file", shop: "Shop", yours: "Yours", typ: "Typical" };
  return {
    grounded: total - counts.typ,
    total,
    segs: order.filter((k) => counts[k]).map((k) => ({ n: counts[k], c: color[k] })),
    rows: order.map((k) => ({ label: label[k], n: counts[k] })),
    aria: order.map((k) => `${label[k]} ${counts[k]}`).join(", "),
  };
}

/** Assumption overrides the glass box can re-cost, with their editor label and unit. */
export const EDITABLE_ASSUMPTIONS: Record<string, [string, string]> = {
  labor_rate: ["Labor rate", "$/h"],
  margin: ["Margin", "% markup on cost, 10 = 10%"],
  overhead: ["Overhead", "% on in-house lines, 15 = 15%"],
  utilization: ["Utilization", "%, 1 to 100"],
  stock_allowance: ["Stock allowance", "× billet"],
  daily_machine_hours: ["Machine hours per day", "h"],
  n_cavities: ["Mold cavities", "count"],
};

/** Assumptions edited as percents (the engine keeps them as fractions): 15 means 15%, never 1,500% (ce-17). */
const PERCENT_LIMITS: Record<string, [number, number]> = { margin: [0, 300], overhead: [0, 300], utilization: [1, 100] };

/** What the editor starts with: a percent for a percent assumption ("15" for 0.15). */
export function assumptionDraft(name: string, value: number): string {
  if (PERCENT_LIMITS[name]) return String(Math.round(value * 100 * 10000) / 10000);
  return String(value);
}

/** The override value an edit sets, or the reason it can't: percents are read as percents and held to limits. */
export function assumptionEdit(name: string, raw: string): { value: number; shown: string } | { err: string } {
  const lim = PERCENT_LIMITS[name];
  if (!lim) {
    const n = Number(raw);
    return raw.trim() && Number.isFinite(n) ? { value: n, shown: raw.trim() } : { err: "Enter a finite number." };
  }
  const t = raw.trim().replace(/\s*%$/, "");
  const n = Number(t);
  if (!t || !Number.isFinite(n)) return { err: "Enter a percent, for example 15 for 15%." };
  if (n < lim[0] || n > lim[1]) return { err: `Enter a percent from ${lim[0]} to ${lim[1]} (15 is 15%).` };
  return { value: n / 100, shown: `${t}%` };
}

/** The override key an assumption edit sets (`cavities` is a costing option, not a rate). */
export function assumptionKey(name: string): string {
  return name === "n_cavities" ? "cavities" : name;
}

export function rateChips(assumptions: readonly CostAssumption[], overrides: Record<string, number> | undefined) {
  const ov = overrides ?? {};
  const t = (a: CostAssumption) => `${assumptionName(a.name)} ${assumptionValue(a.name, a.value, a.unit)}`;
  return {
    bound: assumptions.filter((a) => a.provenance === "SHOP" && a.rate_card == null).map(t),
    /** Values from the org's published rate card ("Labor rate $58/h"). */
    card: assumptions.filter((a) => a.provenance === "SHOP" && a.rate_card != null).map(t),
    still: assumptions.filter((a) => a.provenance === "DEFAULT" && ov[a.name] == null).map(t),
  };
}

/* ------------------------------------------------------------------ */
/*  Compare (F7)                                                       */
/* ------------------------------------------------------------------ */

export interface CompareCell {
  estimate: CostEstimate | null;
  process: string;
  qty: number;
  run: string;
  unit: number | null;
  range: string | null;
}

export interface CompareRow {
  material: string;
  process: string;
  name: string;
  sub: string;
  cells: CompareCell[];
  change: number | null;
}

type Column = { qty: number; run: string; report: CostReport | null };

/** Each row compares one material. A missing column stays empty. */
function compareRows(columns: Column[], byQuantity: boolean): CompareRow[] {
  const grades = new Map<string, CostEstimate>();
  const prices = columns.map(c => {
    const group = new Map<string, CostEstimate>();
    for (const e of finishedRows(c.report).values()) {
      if (!e || e.quantity !== c.qty) continue;
      grades.set(gradeKey(e), e);
      group.set(gradeKey(e), e);
    }
    return group;
  });
  const rows = [...grades].map(([key, { process, material }]) => {
    const cells = columns.map(({ run, qty }, i) => {
      const estimate = prices[i].get(key) ?? null;
      return { process, qty, run, estimate, unit: estimate?.unit_cost_usd ?? null, range: compactRange(estimate) };
    });
    const start = cells[0]?.estimate, end = cells[cells.length - 1]?.estimate;
    const change = byQuantity && start && end && readyToMake(start) === readyToMake(end) && start.unit_cost_usd > 0
      ? ((end.unit_cost_usd - start.unit_cost_usd) / start.unit_cost_usd) * 100 : null;
    const blocked = cells.some(c => c.estimate && !readyToMake(c.estimate));
    const sub = blocked ? material + (cells.some(c => readyToMake(c.estimate)) ? " · check design by order" : " · if redesigned") : material;
    return { process, material, name: methodName(process), sub, cells, change };
  });
  const at = byQuantity ? columns.length - 1 : 0;
  return rows.sort((a, b) => (a.cells[at].unit ?? Infinity) - (b.cells[at].unit ?? Infinity));
}

/** Keep the first-to-last change and include the order the buyer opened. */
export function compareByQty(report: CostReport | null, selected?: number | null) {
  const qs = report ? costedQtys(report) : [];
  const qa = qs[0] ?? null, qb = qs[qs.length - 1] ?? null;
  const sizes = qs.filter(q => q === qa || q === qb || q === selected);
  const rows = compareRows(sizes.map(qty => ({ qty, run: "base", report })), true);
  return { qa, qb, sizes, rows };
}

export function compareByRates(runs: { id: string; report: CostReport | null }[], qty: number): CompareRow[] {
  return compareRows(runs.map(({ id, report }) => ({ qty, run: id, report })), false);
}

/** "−42%"; a change that rounds to the ±100% edge keeps a decimal, so $30,123.93 → $21.94 reads −99.9%, not −100% (ce-20). */
export function changeText(pct: number | null): { text: string; cls: "dn" | "up" | "" } {
  if (pct == null || !Number.isFinite(pct)) return { text: "—", cls: "" };
  const a = Math.abs(pct);
  const digits = a >= 99.5 && a < 100 ? (a >= 99.95 ? 2 : 1) : 0;
  return { text: `${pct < 0 ? "−" : "+"}${a.toFixed(digits)}%`, cls: pct < 0 ? "dn" : "up" };
}

/* ------------------------------------------------------------------ */
/*  History and the decision summary (F8)                              */
/* ------------------------------------------------------------------ */

export interface HistoryRow {
  id: string;
  created_at: string;
  title: string;
  sub: string;
  chip: "c-ok" | "c-warn" | "c-unk";
  tag: string;
  share: string;
  cur: boolean;
}

/** A saved record's what-if label ("What if: overhead 15%"), or null for a price at the part's own inputs. */
export function whatIfOf(d: { what_if?: unknown } | null | undefined): string | null {
  const w = d?.what_if;
  if (typeof w === "string" && w) return w;
  if (w && typeof w === "object" && typeof (w as { label?: unknown }).label === "string") return (w as { label: string }).label;
  return null;
}

export function historyRows(list: readonly CostDecisionSummary[], currentId: string | null): HistoryRow[] {
  return list.map((d) => {
    const cur = d.id === currentId;
    const cross = d.crossover_qty && Number.isFinite(d.crossover_qty) ? ` · tooling pays off near ${qtyText(d.crossover_qty)}` : " · no tooling crossover";
    const approved = d.approval_status === "approved";
    const wi = whatIfOf(d as CostDecisionSummary & { what_if?: unknown });
    return {
      id: d.id,
      created_at: d.created_at,
      // A what-if is listed as one, never as the part's make-now answer (ce-17).
      title: wi ?? (d.make_now_process ? `Make now: ${methodName(d.make_now_process)}` : "No make-now pick"),
      sub: `${qtyListText(d.quantities ?? [])}${cross}${cur ? " · this decision" : ""}`,
      chip: d.is_stale ? "c-warn" : approved ? "c-ok" : "c-unk",
      tag: d.is_stale ? "Out of date" : approved ? "Approved" : "Unreviewed",
      share: d.is_public ? "Shared" : "Private",
      cur,
    };
  });
}

const VERDICT_WORDS: Record<string, string> = { pass: "ready as drawn", issues: "issues to check", fail: "can’t as drawn", unknown: "not checked" };

/** Plain text for email or a ticket: the decision at `q`, each costed quantity, the crossover and the DFM read. */
export function decisionSummary(report: CostReport | null, v: ValidationResult | null, q: number | null, grade?: Grade | null): string {
  if (!report) return "";
  const lines = [`ScaleCAD — ${report.filename}`];
  const be = deriveBreakeven(report);
  const at = be && q != null ? decisionAt(report, be, q, grade) : null;
  if (grade && q != null) {
    const price = at ? `${at.exact ? "" : "about "}${money(at.unit)} each${at.ready ? "" : " after redesign"}` : "no finished price";
    lines.push(`Selected ${methodName(grade.process)} / ${grade.material}${at?.inHouse ? " in-house" : ""} at quantity ${qtyText(q)} · ${price}`);
    if (at && !at.exact) lines.push("Approximate at this quantity. Recalculate to include batch rounding and minimum charges.");
    return lines.join("\n");
  }
  if (at && q != null) {
    lines.push(`${at.inHouse ? "In-house cost breakdown for" : "Make by"} ${inSentence(at.name)} / ${at.curve.material} at quantity ${qtyText(q)}`);
    if (!at.exact) lines.push("  Approximate at this quantity; re-cost it to include batch rounding and minimum charges.");
  } else {
    lines.push("No make-now pick in this decision.");
  }
  const dec = report.decision;
  for (const qty of report.quantities ?? []) {
    const r = dec?.recommendation?.[String(qty)];
    if (!r || !supportsPick(report, qty, r)) continue;
    const lead = r.lead_low_days != null && r.lead_high_days != null ? `, ${+r.lead_low_days.toFixed(1)}-${+r.lead_high_days.toFixed(1)} days` : "";
    lines.push(`  qty ${qtyText(qty)}: ${inSentence(methodName(r.process))}${r.same_process_outside ? " at a job shop" : ""} — ${money(r.unit_cost_usd)}/unit${lead}`);
  }
  if (dec) lines.push(crossoverSentence(report));
  const process = at?.curve.process ?? report.routing?.recommended_process ?? null;
  if (process) {
    const ps = v?.process_scores.find((p) => p.process === process);
    lines.push(`DFM · ${methodName(process)}: ${VERDICT_WORDS[ps?.verdict ?? "unknown"] ?? "not checked"}`);
  }
  return lines.join("\n");
}

/* ------------------------------------------------------------------ */
/*  Session words                                                      */
/* ------------------------------------------------------------------ */

export function scenarioLabel(shopName: string | null, overrides: Record<string, number> | undefined): string {
  const parts: string[] = [];
  if (shopName) parts.push(shopName);
  for (const [k, v] of Object.entries(overrides ?? {})) parts.push(`${k} ${v}`);
  return parts.length ? parts.join(" · ") : "Engine";
}

/* ------------------------------------------------------------------ */
/*  3D on the Summary                                                  */
/* ------------------------------------------------------------------ */

export type ThreeSource =
  | { kind: "file" }
  | { kind: "kept" }
  | { kind: "loading" }
  | { kind: "kept-error"; text: string }
  | { kind: "needs-file"; text: string };

/** Use the file in this tab, then the authorized server preview. Explain
 * when the person needs to choose the file again. */
export function threeSource(o: {
  hasFile: boolean;
  /** the part's mesh hash; null without one */
  part: string | null;
  /** undefined while asking; null when the kept file's status didn't load */
  kept: boolean | null | undefined;
  hasKeptMesh: boolean;
  keptError: string | null;
  filename: string | null;
}): ThreeSource {
  if (o.hasFile) return { kind: "file" };
  const name = o.filename ?? "The CAD file";
  if (o.part && o.kept === undefined) return { kind: "loading" };
  if (o.part && o.hasKeptMesh) return { kind: "kept" };
  if (o.part && o.kept === true && o.keptError) return { kind: "kept-error", text: /[.?!]$/.test(o.keptError.trim()) ? o.keptError.trim() : `${o.keptError.trim()}.` };
  if (o.part && o.kept === false) return { kind: "needs-file", text: `${name} isn’t in this browser, and its file wasn’t kept with the part. Choose it again to turn the part and see findings on it.` };
  return { kind: "needs-file", text: `${name} isn’t in this browser. Choose it again to turn the part and see findings on it.` };
}
