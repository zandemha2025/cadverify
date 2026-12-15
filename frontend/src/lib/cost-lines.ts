/** Reconcile a printed unit price the same way as the two CSVs and PDF in costing/footing.py. */
export const ROUNDING_KEY = "rounding";

type Places = 2 | 4 | 6;

function scaled(v: number, places: Places) {
  if (!Number.isFinite(v)) return 0;
  // Shift the decimal string first. Multiplying 1.005 by 100 loses the half step.
  const [digits, exponent = "0"] = Math.abs(v).toString().split("e");
  return Math.sign(v) * Math.round(Number(digits + "e" + (Number(exponent) + places)));
}

export function cents(v: number): number {
  return scaled(v, 2);
}

/** The engine driver that explains a line (its formula, tag and band). */
const LINE_DRIVER: Record<string, string> = {
  amortized_fixed: "setup_cost",
  tooling: "tooling_per_part",
  tolerance: "tolerance_class",
  min_charge_floor: "min_charge_floor",
  finish_machining: "finish_machining",
};

export function lineDriver(key: string): string {
  return LINE_DRIVER[key] ?? `${key}_cost`;
}

/** A record priced before tooling became its own line (ce-04): its "amortized_fixed" holds the
 *  setup and the tool's share together, and must be named so. */
export function foldedTooling(e: { line_items?: Record<string, number> | null; drivers?: readonly { name: string }[] | null }): boolean {
  const items = e.line_items ?? {};
  return "amortized_fixed" in items && !("tooling" in items) && (e.drivers ?? []).some((d) => d.name === "tooling_cost");
}

export interface Footing {
  lines: { key: string; usd: number }[];
  places: Places;
  unit: number;
  adjustment: number;
  isRounding: boolean;
  exactSum: number;
  printedSum: number;
}

export function footLines(items: Record<string, number> | null | undefined, unit: number): Footing {
  const places = cents(unit) / 100 === unit ? 2
    : Math.abs(unit) < .001 && scaled(unit, 4) / 10_000 !== unit ? 6 : 4;
  const scale = 10 ** places;
  const lines: Footing["lines"] = [];
  let exactSum = 0;
  let printed = 0;
  for (const [key, usd] of Object.entries(items ?? {})) {
    if (!Number.isFinite(usd) || usd === 0) continue;
    const amount = scaled(usd, places);
    lines.push({ key, usd: amount / scale });
    printed += amount;
    exactSum += usd;
  }
  const price = scaled(unit, places);
  // At most half the last printed digit can be lost in rounding the sum.
  const error = Number.EPSILON * Math.max(1, Math.abs(unit)) * lines.length;
  const isRounding = Math.abs(exactSum - price / scale) <= 0.5 / scale + error;
  return {
    lines, places, unit: price / scale, isRounding, adjustment: (price - printed) / scale,
    exactSum, printedSum: printed / scale,
  };
}

export function roundingWords(f: Footing): string {
  const usd = (v: number, d: number) => `$${v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
  const unit = usd(f.unit, f.places);
  if (!f.isRounding) return `The source lines add to ${usd(f.exactSum, Math.max(4, f.places))}. Check the difference from ${unit}.`;
  if (f.places === 6) return `Each line shows six decimal places. The original amounts add up to ${unit} per part.`;
  if (f.places === 4) return `Each line shows four decimal places. The original amounts add up to ${unit} per part.`;
  return `We round each line to the nearest cent. Left unrounded they add to ${usd(f.exactSum, 4)}, which is ${unit}.`;
}

/** An older record without line items can still show drivers. Only compare a supplied set of inputs. */
export function inputMismatch(e: { line_items?: Record<string, number> | null; unit_cost_usd: number } | null | undefined) {
  if (!e?.line_items || !Object.keys(e.line_items).length) return null;
  const f = footLines(e.line_items, e.unit_cost_usd);
  return f.isRounding ? null : roundingWords(f);
}
