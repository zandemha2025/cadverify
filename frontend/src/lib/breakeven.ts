/**
 * Make-vs-buy breakeven derivation — PURE (no React, no DOM).
 *
 * The cost engine returns a discrete `unit_cost_usd` per process, material and quantity.
 * For the live quantity slider + breakeven chart we need a continuous
 * cost/unit curve per process and material. Every manufacturing cost is a fixed (tooling /
 * setup) part amortised over the run plus a per-unit variable part:
 *
 *     unit(q) = fixedAmort / q + variablePerUnit
 *
 * Preserve every reported point. Between and beyond them, an estimate that
 * carries the model's own structure (`qty_model`, ce-06) is priced by it: the
 * engine's own number at that quantity, learning and order minimums included.
 * An older record without it falls back to interpolating in inverse quantity,
 * which is approximate: minimum charges and batch rounding need a fresh run.
 */
import type { CostReport, CostEstimate } from "@/lib/api";
import { finishedRows, gradeKey, readyToMake, toolingCrossover } from "../components/v4/part/operation-coverage.ts";
import { unitCostAt as modelUnitCostAt } from "./qty-model.ts";

export interface ProcessCurve {
  process: string;
  material: string;
  /** amortised fixed cost: unit(q) = fixedAmort / q + variablePerUnit */
  fixedAmort: number;
  variablePerUnit: number;
  dfmReady: boolean;
  /** When only some orders pass, their exact quantities remain eligible. */
  readyQuantities?: number[];
  /** lead-time window (days) from the representative estimate */
  leadLow: number | null;
  leadHigh: number | null;
  /** the actually-costed (qty, unit) points, for reference dots */
  points: { qty: number; unit: number }[];
  /** An omitted operation at a specific lot must not be filled in by interpolation. */
  excludedQuantities?: number[];
  /** An estimate carrying the model's own structure: the curve is then exact between points. */
  model?: Pick<CostEstimate, "qty_model"> | null;
}

export interface Breakeven {
  curves: ProcessCurve[];
  qtyMin: number;
  qtyMax: number;
  /** authoritative crossover from the engine (make → tool/buy) */
  crossoverQty: number | null;
  makeNowProcess: string;
  toolingProcess: string | null;
}

export interface Recommendation {
  curve: ProcessCurve;
  unitCost: number;
  dfmReady: boolean;
}

/** A curve priced by the model's own structure at every quantity (its estimate carries `qty_model`). */
export function isModeled(c: ProcessCurve): boolean {
  return !!c.model && modelUnitCostAt(c.model, 1) != null;
}

/**
 * The cost-by-quantity chart's note (C1): a record whose curves carry the
 * model (`qty_model`) is the model's own price at every quantity; an older one
 * is interpolated between the costed quantities, which is approximate. When
 * only some curves carry it, the others are named.
 */
export function chartScaleNote(curves: readonly ProcessCurve[], name: (process: string) => string = (p) => p): string {
  const rough = curves.filter((c) => !isModeled(c));
  if (!curves.length || rough.length === curves.length) return "Log scales · approximate between costed quantities";
  if (!rough.length) return "Log scales · the model’s own price at every quantity";
  const names = [...new Set(rough.map((c) => name(c.process)))];
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
  return `Log scales · the model’s own price at every quantity; ${list} approximate between costed quantities`;
}

export function readyAt(c: ProcessCurve, q: number): boolean {
  return c.dfmReady || !!c.readyQuantities?.includes(q);
}

/** unit cost of a curve at quantity q. */
export function unitCostAt(c: ProcessCurve, q: number): number {
  if (q <= 0) return Infinity;
  const exact = c.points.find((p) => p.qty === q);
  if (exact) return exact.unit;
  if (c.excludedQuantities?.includes(q)) return Infinity;
  const modeled = c.model ? modelUnitCostAt(c.model, q) : null;
  if (modeled != null) return modeled;
  const upper = c.points.findIndex((p) => p.qty > q);
  if (upper > 0) {
    const lo = c.points[upper - 1];
    const hi = c.points[upper];
    const fraction = (1 / q - 1 / lo.qty) / (1 / hi.qty - 1 / lo.qty);
    return lo.unit + fraction * (hi.unit - lo.unit);
  }
  return c.fixedAmort / q + c.variablePerUnit;
}

function fitCurve(ests: CostEstimate[]): {
  fixedAmort: number;
  variablePerUnit: number;
} {
  const pts = ests
    .map((e) => ({ q: e.quantity, u: e.unit_cost_usd }))
    .sort((a, b) => a.q - b.q);

  if (pts.length >= 2) {
    const lo = pts[0];
    const hi = pts[pts.length - 1];
    const denom = 1 / lo.q - 1 / hi.q;
    if (Math.abs(denom) > 1e-12) {
      const a = (lo.u - hi.u) / denom; // fixedAmort
      const b = lo.u - a / lo.q; // variablePerUnit
      if (Number.isFinite(a) && Number.isFinite(b)) {
        return { fixedAmort: Math.max(0, a), variablePerUnit: Math.max(0, b) };
      }
    }
  }

  // Single costed quantity: prefer the engine's own fixed/variable split when
  // it reproduces the reported unit cost, else fall back to a flat line.
  const e = ests[0];
  if (e) {
    const a = e.fixed_cost_usd;
    const b = e.variable_cost_usd;
    if (a != null && b != null) {
      const pred = a / e.quantity + b;
      const tol = Math.max(0.05, e.unit_cost_usd * 0.05);
      if (Math.abs(pred - e.unit_cost_usd) < tol) {
        return { fixedAmort: Math.max(0, a), variablePerUnit: Math.max(0, b) };
      }
    }
    return { fixedAmort: 0, variablePerUnit: e.unit_cost_usd };
  }
  return { fixedAmort: 0, variablePerUnit: 0 };
}

export function deriveBreakeven(report: CostReport): Breakeven | null {
  const dec = report.decision;
  if (!dec) return null;

  const byGrade = new Map<string, CostEstimate[]>();
  const checked = new Map<string, Set<number>>();
  for (const e of report.estimates) {
    const sizes = checked.get(e.process) ?? new Set<number>();
    sizes.add(e.quantity);
    checked.set(e.process, sizes);
  }
  for (const e of finishedRows(report).values()) {
    if (!e) continue;
    const key = gradeKey(e);
    const group = byGrade.get(key) ?? [];
    group.push(e);
    byGrade.set(key, group);
  }

  const curves: ProcessCurve[] = [];
  for (const ests of byGrade.values()) {
    const rep = ests[0];
    const { fixedAmort, variablePerUnit } = fitCurve(ests);
    const ready = ests.filter(readyToMake);
    const priced = new Set(ests.map(e => e.quantity));
    // No interpolation over another grade's order, excluded operations or conflicting rows.
    const excluded = [...checked.get(rep.process)!].filter(q => !priced.has(q));
    curves.push({
      process: rep.process,
      material: rep.material,
      fixedAmort,
      variablePerUnit,
      dfmReady: ready.length === ests.length,
      readyQuantities: ready.length === ests.length ? undefined : ready.map(e => e.quantity),
      leadLow: rep.lead_time?.low_days ?? null,
      leadHigh: rep.lead_time?.high_days ?? null,
      excludedQuantities: excluded.length ? excluded : undefined,
      points: ests
        .map((e) => ({ qty: e.quantity, unit: e.unit_cost_usd }))
        .sort((a, b) => a.qty - b.qty),
      model: ests.find((e) => e.qty_model) ?? null,
    });
  }

  const qs = report.quantities.length ? report.quantities : [1];
  const qtyMin = 1;
  const maxCosted = Math.max(...qs);
  const crossover = toolingCrossover(report);
  const qtyMax = Math.ceil(
    Math.max(maxCosted, crossover ? crossover * 2 : 0, 10000)
  );

  return {
    curves,
    qtyMin,
    qtyMax,
    crossoverQty: crossover,
    makeNowProcess: dec.make_now_process,
    toolingProcess: dec.tooling_process,
  };
}

/**
 * Cheapest DFM-ready process at quantity q (the recommendation that "live-flips"
 * as the slider moves). Falls back to the cheapest overall if nothing is
 * DFM-ready as-modeled.
 */
export function recommendAt(b: Breakeven, q: number): Recommendation | null {
  if (!b.curves.length) return null;
  const scored = b.curves
    .map((c) => ({ c, u: unitCostAt(c, q) }))
    .filter(({ u }) => Number.isFinite(u))
    .sort((x, y) => x.u - y.u);
  if (!scored.length) return null;
  const ready = scored.find((s) => readyAt(s.c, q));
  const pick = ready ?? scored[0];
  return { curve: pick.c, unitCost: pick.u, dfmReady: readyAt(pick.c, q) };
}

/** Log-map a slider position [0,1] to a quantity in [qtyMin, qtyMax]. */
export function posToQty(b: Breakeven, pos: number): number {
  const lo = Math.log(Math.max(1, b.qtyMin));
  const hi = Math.log(b.qtyMax);
  return Math.round(Math.exp(lo + (hi - lo) * pos));
}

/** Inverse of posToQty. */
export function qtyToPos(b: Breakeven, qty: number): number {
  const lo = Math.log(Math.max(1, b.qtyMin));
  const hi = Math.log(b.qtyMax);
  const q = Math.min(b.qtyMax, Math.max(b.qtyMin, qty));
  return (Math.log(q) - lo) / (hi - lo);
}

/** Log-spaced quantity samples for charting the curves. */
export function sampleQuantities(b: Breakeven, n = 48): number[] {
  const lo = Math.log(Math.max(1, b.qtyMin));
  const hi = Math.log(b.qtyMax);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    out.push(Math.round(Math.exp(lo + ((hi - lo) * i) / (n - 1))));
  }
  for (const c of b.curves) out.push(...c.points.map((p) => p.qty), ...(c.excludedQuantities ?? []));
  return [...new Set(out)].sort((a, b) => a - b);
}
