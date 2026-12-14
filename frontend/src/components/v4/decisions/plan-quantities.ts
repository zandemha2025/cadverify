import type { Usage } from "./domain";

export const quantityFields = {
  stock: ["on_hand", "reserved", "demand"],
  pairs: ["pairs", "yield_percent", "capacity"],
} as const;
export type Calculation = keyof typeof quantityFields;
export type QuantityField = (typeof quantityFields)[Calculation][number];
export type Draft = Partial<Record<QuantityField, string>>;
export const quantityLabels: Record<QuantityField, string> = {
  on_hand: "Pieces on hand",
  reserved: "Reserved pieces",
  demand: "Additional demand",
  pairs: "Usable pairs needed",
  yield_percent: "Expected yield (%)",
  capacity: "Available starts (optional)",
};

export type Issue = { field: QuantityField; message: string };
export type QuantityResult =
  | { kind: "stock"; result: { available: number; gap: number } }
  | { kind: "pairs"; result: { starts: number; short_starts: number | null } };

export function quantityRequest(kind: Calculation, draft: Draft, usage: Pick<Usage, "id" | "version"> | null) {
  const values: Partial<Record<QuantityField, number>> = {};
  for (const field of quantityFields[kind]) {
    const raw = (draft[field] ?? "").trim();
    if (field === "capacity" && !raw) continue;
    const percent = field === "yield_percent";
    const digits = percent ? /^[0-9]{1,3}$/ : /^[0-9]{1,24}$/;
    const value = digits.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(value) || (percent ? value < 1 || value > 100 : value > 100_000_000)) {
      const message = percent
        ? "Enter expected yield as a whole number from 1 to 100."
        : quantityLabels[field] + " must be a whole number from 0 to 100,000,000.";
      return { issue: { field, message } };
    }
    values[field] = value;
  }
  const reference = usage ? { usage_id: usage.id, usage_version: usage.version } : {};
  const inputs =
    kind === "stock"
      ? { on_hand: values.on_hand, reserved: values.reserved, demand: values.demand }
      : { demand: values.pairs, yield_percent: values.yield_percent, capacity: values.capacity ?? null };
  return { request: { kind, ...inputs, ...reference } };
}

function count(value: number, unit: string) {
  return value.toLocaleString("en-US") + " " + unit + (value === 1 ? "" : "s");
}

export function quantitySummary(response: QuantityResult) {
  if (response.kind === "stock") {
    const { available, gap } = response.result;
    const balance =
      available < 0
        ? "Reservations exceed stock by " + count(-available, "piece") + "."
        : count(available, "piece") + " available.";
    if (!gap) return balance + " No shortage.";
    return balance + " " + count(gap, "piece") + (available < 0 ? " short in total." : " short.");
  }
  const { starts, short_starts } = response.result;
  const total = count(starts, "start") + " needed. ";
  if (short_starts === null) return total + "Capacity unknown.";
  return total + (short_starts ? count(short_starts, "start") + " over capacity." : "Within the capacity entered.");
}
