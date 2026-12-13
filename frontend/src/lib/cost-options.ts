import type { CostOptions } from "./api";

export const DEFAULT_COST_OPTIONS: CostOptions = {
  qty: "50,5000",
  region: "auto",
  cavities: 1,
  complexity: "moderate",
  material_class: null,
  units: "mm",
  shop: null,
  overrides: {},
};

/** Material selectors use a string value, while the pricing inputs use null for automatic. */
export function materialFromSelect(value: string): string | null {
  return value === "auto" ? null : value;
}
