import { unitDollars } from "../measurements.ts";

type Quantity = number | string;
export type AnnualPrice = {
  usd: string | null;
  usd_each: number | null;
  price_lot?: { price_usd: number; per: number };
};

// Large assemblies arrive as strings so their last units and cents survive the browser.
export function units(quantity: Quantity | null, qualifier = "") {
  const word = String(quantity) === "1" ? "unit" : "units";
  return [quantity ?? "Unknown", qualifier, word].filter(value => value !== "").join(" ");
}

export function annualAmount(usd: string | null) {
  if (usd === null) return "Price unknown";
  return "USD " + usd + (usd === "0.00" ? " after rounding" : "");
}

export function annualTotal({ units: total, priced_units: priced, usd }: { units: Quantity; priced_units: Quantity; usd: string }) {
  if (String(total) === "0") return units(total);
  const amount = annualAmount(String(priced) === "0" ? null : usd);
  const coverage = String(priced) !== "0" && String(priced) !== String(total) ? " for " + units(priced, "priced") : "";
  return units(total) + " · " + amount + coverage;
}

export function annualPrice({ usd, usd_each, price_lot }: AnnualPrice) {
  if (usd == null || usd_each == null) return null;
  return price_lot ? unitDollars(price_lot.price_usd) + " per " + price_lot.per : unitDollars(usd_each) + " each";
}
