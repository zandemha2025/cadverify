/** Match the comparison rows. Use six decimal places, keeping six significant digits for very small amounts. */
export function measuredNumber(value: number, minimumFractionDigits: 0 | 2 = 0): string {
  const size = Math.abs(value);
  if (size > 0 && size < 1e-9) return Number(value.toPrecision(6)).toExponential();
  const maximumFractionDigits = size > 0 ? Math.max(6, 5 - Math.floor(Math.log10(size))) : 6;
  return value.toLocaleString("en-US", { minimumFractionDigits, maximumFractionDigits });
}

/** Keep fractional cents wherever a buyer compares a price per part. */
export function unitDollars(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v < 0 ? "−" : ""}$${measuredNumber(Math.abs(v), 2)}`;
}

/** Keep entered digits. If a division needs rounding, say so next to the price. */
export function quotedDollars(value: number): string {
  if (!Number.isFinite(value)) return "—";
  if (Number(value.toFixed(12)) !== value) return `about ${unitDollars(value)}`;
  return value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 12 });
}
