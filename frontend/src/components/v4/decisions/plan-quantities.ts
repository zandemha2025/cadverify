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

export type Issue = { field: string; message: string };
export const dayLabels = {
  day: "offset",
  confirmed_receipts: "confirmed receipts",
  additional_demand: "additional demand",
  unconfirmed_receipts: "unconfirmed receipts (optional)",
};
export const shiftLabels = {
  minutes: "Shift minutes",
  setup_minutes: "Setup minutes",
  minutes_per_start: "Minutes per start",
};
export type DayDraft = Record<keyof typeof dayLabels, string>;
export type ShiftDraft = Record<keyof typeof shiftLabels, string>;
export type QuantityOptions = { schedule?: DayDraft[]; shift?: ShiftDraft; manual?: boolean };

export function activeShift(options: QuantityOptions) {
  return options.manual ? undefined : options.shift;
}

type Day = {
  day: number;
  confirmed_receipts: number;
  additional_demand: number;
  unconfirmed_receipts?: number | null;
};
type Shift = Record<keyof ShiftDraft, number>;
export type Quantity =
  | { kind: "stock"; on_hand: number; reserved: number; demand: number; schedule?: Day[] }
  | { kind: "pairs"; demand: number; yield_percent: number; capacity: number | null; shift?: Shift };
export type QuantityRequest = Quantity & { usage_id?: string; usage_version?: number };
export type QuantityResult =
  | {
      kind: "stock";
      result: {
        available: number;
        gap: number;
        timeline?: { day: number; balance: number; gap: number }[];
        first_shortage_day?: number | null;
        closing_balance?: number;
      };
    }
  | { kind: "pairs"; result: { starts: number; short_starts: number | null; shift_capacity?: number } };

function whole(text: string, min = 0, max = 100_000_000) {
  const raw = text.trim();
  const value = /^[0-9]{1,24}$/.test(raw) ? Number(raw) : NaN;
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
}

function stockDays(days: DayDraft[]): Day[] | Issue {
  if (days.length > 365) return { field: "day_365_day", message: "Enter up to 365 days." };
  const rows: Day[] = [];
  for (const [i, row] of days.entries()) {
    const issue = (key: keyof DayDraft, hint: string) => ({
      field: "day_" + i + "_" + key,
      message: "Day " + (i + 1) + " " + dayLabels[key] + " " + hint,
    });
    const day = whole(row.day, 1, 3650);
    if (day === null) return issue("day", "must be a whole number from 1 to 3,650.");
    if (i && day <= rows[i - 1].day) return issue("day", "must come after the previous day.");
    const countHint = "must be a whole number from 0 to 100,000,000.";
    const confirmed_receipts = whole(row.confirmed_receipts);
    if (confirmed_receipts === null) return issue("confirmed_receipts", countHint);
    const additional_demand = whole(row.additional_demand);
    if (additional_demand === null) return issue("additional_demand", countHint);
    const input: Day = { day, confirmed_receipts, additional_demand };
    if (row.unconfirmed_receipts.trim()) {
      const unconfirmed = whole(row.unconfirmed_receipts);
      if (unconfirmed === null) return issue("unconfirmed_receipts", countHint);
      input.unconfirmed_receipts = unconfirmed;
    }
    rows.push(input);
  }
  return rows;
}

function shiftTime(shift: ShiftDraft): Shift | Issue {
  const minutes = whole(shift.minutes, 0, 1440);
  if (minutes === null) return { field: "minutes", message: "Enter a shift of 0 to 1,440 whole minutes." };
  const setup_minutes = whole(shift.setup_minutes, 0, minutes);
  if (setup_minutes === null)
    return { field: "setup_minutes", message: "Enter whole setup minutes within the length of the shift." };
  const minutes_per_start = whole(shift.minutes_per_start, 1, 1440);
  if (minutes_per_start === null)
    return { field: "minutes_per_start", message: "Enter 1 to 1,440 whole minutes per start." };
  return { minutes, setup_minutes, minutes_per_start };
}

export function quantityRequest(
  kind: Calculation,
  draft: Draft,
  usage: Pick<Usage, "id" | "version"> | null,
  options: QuantityOptions = {},
): { issue: Issue; request?: never } | { request: QuantityRequest; issue?: never } {
  const values: Partial<Record<QuantityField, number>> = {};
  const time = activeShift(options);
  for (const field of quantityFields[kind]) {
    const raw = (draft[field] ?? "").trim();
    if (field === "capacity" && (!raw || time)) continue;
    const percent = field === "yield_percent";
    const value = percent ? whole(raw, 1, 100) : whole(raw);
    if (value === null || (percent && raw.length > 3)) {
      const message = percent
        ? "Enter expected yield as a whole number from 1 to 100."
        : quantityLabels[field] + " must be a whole number from 0 to 100,000,000.";
      return { issue: { field, message } };
    }
    values[field] = value;
  }
  const reference = usage ? { usage_id: usage.id, usage_version: usage.version } : {};
  if (kind === "stock") {
    const days = stockDays(options.schedule ?? []);
    if (!Array.isArray(days)) return { issue: days };
    const counts = { on_hand: values.on_hand!, reserved: values.reserved!, demand: values.demand! };
    return { request: { kind, ...counts, ...reference, ...(days.length ? { schedule: days } : {}) } };
  }
  const shift = time && shiftTime(time);
  if (shift && "field" in shift) return { issue: shift };
  const counts = { demand: values.pairs!, yield_percent: values.yield_percent!, capacity: values.capacity ?? null };
  return { request: { kind, ...counts, ...reference, ...(shift ? { shift } : {}) } };
}

function count(value: number, unit: string) {
  return value.toLocaleString("en-US") + " " + unit + (value === 1 ? "" : "s");
}

export function quantitySummary(response: QuantityResult) {
  if (response.kind === "stock") {
    const { available, gap, timeline } = response.result;
    const period = timeline ? "Day 0 · " : "";
    const balance =
      available < 0
        ? "Reservations exceed stock by " + count(-available, "piece") + "."
        : count(available, "piece") + " available.";
    if (!gap) return period + balance + " No shortage.";
    return period + balance + " " + count(gap, "piece") + (available < 0 ? " short in total." : " short.");
  }
  const { starts, short_starts } = response.result;
  const total = count(starts, "start") + " needed. ";
  if (short_starts === null) return total + "Capacity unknown.";
  if (short_starts) return total + count(short_starts, "start") + " over capacity.";
  return total + (response.result.shift_capacity === undefined ? "Within the capacity entered." : "Within shift capacity.");
}

export function projectionSummary(answer: QuantityResult) {
  if (answer.kind === "pairs") {
    const capacity = answer.result.shift_capacity;
    if (capacity === undefined) return "";
    return count(capacity, "start") + (capacity === 1 ? " fits" : " fit") + " after setup.";
  }
  const { first_shortage_day, closing_balance } = answer.result;
  if (first_shortage_day === undefined || closing_balance === undefined) return "";
  const shortage = first_shortage_day === null
    ? "No shortage on the entered days."
    : "First shortage on day " + first_shortage_day + ".";
  return shortage + " Closing balance " + closing_balance.toLocaleString("en-US") + ".";
}
