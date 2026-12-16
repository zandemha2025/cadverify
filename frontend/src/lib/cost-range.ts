import type { CostEstimate } from "./api.ts";

/** Saved and shared estimates may carry only part of the full confidence record. */
export type CostInterval = {
  low_usd?: number | null;
  high_usd?: number | null;
  point_usd?: number | null;
  half_width_pct?: number | null;
  method?: string | null;
  validated?: boolean | null;
  n_samples?: number | null;
};

export function usableInterval(c: CostInterval | null | undefined): c is CostInterval & { low_usd: number; high_usd: number } {
  return c?.low_usd != null && c.high_usd != null && Number.isFinite(c.low_usd)
    && Number.isFinite(c.high_usd) && c.low_usd >= 0 && c.high_usd >= c.low_usd;
}

export function rangeBasis(c: CostInterval): string {
  if (c.method === "assumption-band") return "Assumed range";
  if (c.validated === true) {
    const n = c.n_samples;
    return n != null && Number.isSafeInteger(n) && n > 0
      ? `Based on ${n} real cost record${n === 1 ? "" : "s"}`
      : "Based on real cost records";
  }
  if (c.method === "measured-residual" && c.validated === false) return "Based on synthetic data";
  return "No verified job data";
}

// The service reports the larger distance from its centre. It can also adjust
// that centre for past errors. Only show ± if it reproduces both printed prices.
export function symmetricPercent(c: CostInterval | null | undefined, unit: number | null | undefined): number | null {
  if (!usableInterval(c) || c.method === "measured-residual" || c.validated) return null;
  const pct = c.half_width_pct;
  if (unit == null || !Number.isFinite(unit) || unit <= 0 || pct == null || !Number.isFinite(pct) || pct < 0) return null;
  if (c.point_usd != null && c.point_usd !== unit) return null;
  // Older records kept whole cents. Fractional records follow costing.confidence.band_price.
  const centsOnly = [unit, c.low_usd, c.high_usd].every(value => Math.round(value * 100) / 100 === value);
  const agrees = (shown: number, expected: number) => {
    const places = centsOnly ? 2 : Math.max(4, 1 - Math.floor(Math.log10(shown)));
    return Math.abs(shown - expected) <= 0.5 * 10 ** -places + Number.EPSILON * unit;
  };
  const delta = unit * pct / 100;
  return agrees(c.low_usd, unit - delta) && agrees(c.high_usd, unit + delta) ? pct : null;
}

/** Only a symmetric assumption can be reused at an interpolated quantity. */
export function estimateInterval(e: CostEstimate | null, unit = e?.unit_cost_usd, exact = true) {
  const missing = { band: null, lo: null, hi: null, basis: null };
  if (!e || unit == null || !Number.isFinite(unit) || unit <= 0) return missing;
  const c = e.confidence;
  const band = c ? symmetricPercent(c, e.unit_cost_usd) : e.est_error_band_pct;
  if (exact && usableInterval(c)) {
    return { band, lo: c.low_usd, hi: c.high_usd, basis: rangeBasis(c) };
  }
  if (band == null || !Number.isFinite(band) || band <= 0 || band > 100) return missing;
  return {
    band, lo: unit * (1 - band / 100), hi: unit * (1 + band / 100),
    basis: exact ? "Assumed range" : "Assumed range from the nearest order size",
  };
}
