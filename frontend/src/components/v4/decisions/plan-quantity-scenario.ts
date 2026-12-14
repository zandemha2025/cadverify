import { quantityFields, quantityLabels, shiftLabels } from "./plan-quantities.ts";
import type { Calculation, Draft, Quantity, QuantityOptions, QuantityRequest, QuantityResult } from "./plan-quantities.ts";
import type { Saved, Sector } from "./simulation";

export type QuantityPreview = {
  sector: Sector;
  quantity_kind: Calculation;
  synthetic: true;
  inputs: { quantity: Quantity };
  usage_id: string | null;
  usage_version: number | null;
  input_sha256: string;
  result_sha256: string;
  report: {
    status: "hold";
    portfolio: null;
    sector: QuantityResult & { scope_eligible: false; plan: "hold" };
  };
};

export type SavedQuantity = QuantityPreview &
  Pick<Saved, "id" | "title" | "version" | "latest_version" | "stale" | "integrity" | "updated_at">;

export function quantityScenario({ usage_id, usage_version, ...quantity }: QuantityRequest) {
  const sector: Sector = quantity.kind === "stock" ? "spares" : "tooling";
  return { sector, inputs: { quantity }, ...(usage_id ? { usage_id, usage_version } : {}) };
}

export function draftFromQuantity(q: Quantity): Draft {
  return q.kind === "stock"
    ? { on_hand: String(q.on_hand), reserved: String(q.reserved), demand: String(q.demand) }
    : { pairs: String(q.demand), yield_percent: String(q.yield_percent), capacity: String(q.capacity ?? "") };
}

export function optionsFromQuantity(q?: Quantity): QuantityOptions {
  if (q?.kind === "stock" && q.schedule) return {
    schedule: q.schedule.map((row) => ({
      day: String(row.day),
      confirmed_receipts: String(row.confirmed_receipts),
      additional_demand: String(row.additional_demand),
      unconfirmed_receipts: String(row.unconfirmed_receipts ?? ""),
    })),
  };
  if (q?.kind === "pairs" && q.shift) return {
    shift: {
      minutes: String(q.shift.minutes),
      setup_minutes: String(q.shift.setup_minutes),
      minutes_per_start: String(q.shift.minutes_per_start),
    },
  };
  return {};
}

export function quantityFacts(q: Quantity) {
  const draft = draftFromQuantity(q);
  const facts = new Map<string, string>();
  for (const field of quantityFields[q.kind]) {
    if (field === "capacity" && q.kind === "pairs" && q.shift) continue;
    facts.set(field === "capacity" ? "Available starts" : quantityLabels[field], draft[field] || "Unknown");
  }
  if (q.kind === "stock") {
    for (const row of q.schedule ?? []) {
      const label = "Day " + row.day;
      facts.set(label + " confirmed receipts", String(row.confirmed_receipts));
      facts.set(label + " additional demand", String(row.additional_demand));
      facts.set(label + " unconfirmed receipts", String(row.unconfirmed_receipts ?? "Unknown"));
    }
  } else if (q.shift) {
    facts.set(shiftLabels.minutes, String(q.shift.minutes));
    facts.set(shiftLabels.setup_minutes, String(q.shift.setup_minutes));
    facts.set(shiftLabels.minutes_per_start, String(q.shift.minutes_per_start));
  }
  return facts;
}

export function comparisonRows(before: Quantity, after: Quantity) {
  const a = quantityFacts(before);
  const b = quantityFacts(after);
  return [...new Set([...a.keys(), ...b.keys()])]
    .filter((label) => a.get(label) !== b.get(label))
    .map((label) => [label, a.get(label) ?? "Not included", b.get(label) ?? "Not included"]);
}

function projectionMatches(q: Quantity, answer: QuantityResult) {
  if (q.kind === "pairs") {
    return answer.kind === "pairs" && (!!q.shift === Number.isInteger(answer.result.shift_capacity));
  }
  if (answer.kind !== "stock") return false;
  const { timeline, first_shortage_day, closing_balance } = answer.result;
  if (!q.schedule) return !timeline && first_shortage_day === undefined && closing_balance === undefined;
  return timeline?.length === q.schedule.length &&
    q.schedule.every((row, index) => timeline[index].day === row.day) &&
    first_shortage_day !== undefined && Number.isInteger(closing_balance);
}

export function matchesPreview(
  receipt: QuantityPreview,
  request: ReturnType<typeof quantityScenario>,
  checked?: QuantityResult,
) {
  const q = request.inputs.quantity;
  const actual = receipt.report.sector;
  if (
    receipt.sector !== request.sector ||
    receipt.quantity_kind !== q.kind ||
    receipt.inputs.quantity.kind !== q.kind ||
    !projectionMatches(q, actual) ||
    receipt.usage_id !== (request.usage_id ?? null) ||
    receipt.usage_version !== (request.usage_version ?? null) ||
    !/^[a-f0-9]{64}$/.test(receipt.input_sha256) ||
    !/^[a-f0-9]{64}$/.test(receipt.result_sha256) ||
    receipt.synthetic !== true ||
    receipt.report.status !== "hold" ||
    receipt.report.portfolio !== null ||
    actual.plan !== "hold" ||
    actual.scope_eligible !== false ||
    comparisonRows(q, receipt.inputs.quantity).length
  ) return false;
  if (!checked) return true;
  if (checked.kind === "stock")
    return actual.kind === "stock" &&
      checked.result.gap === actual.result.gap &&
      checked.result.available === actual.result.available;
  return actual.kind === "pairs" &&
    checked.result.short_starts === actual.result.short_starts &&
    checked.result.starts === actual.result.starts;
}

export function canSaveQuantity(
  writable: boolean,
  usage: { active: boolean; permissions: readonly string[] } | null,
  historical: boolean,
) {
  if (!writable || historical) return false;
  return !usage || (usage.active && usage.permissions.includes("read") && usage.permissions.includes("write"));
}

export function validScenarioName(name: string) {
  const title = name.trim();
  return title.length > 0 && [...title].length <= 160 && [...title].every((ch) => ch.charCodeAt(0) >= 32);
}

export function saveQuantity(preview: QuantityPreview, name: string, version?: number) {
  const title = name.trim();
  if (!validScenarioName(title)) throw new Error("Enter a scenario name of up to 160 characters.");
  const values = { title, inputs: preview.inputs, preview_sha256: preview.input_sha256 };
  const linked = preview.usage_id ? { usage_version: preview.usage_version } : {};
  if (version) return { ...values, ...linked, expected_version: version };
  return { ...values, ...linked, sector: preview.sector, ...(preview.usage_id ? { usage_id: preview.usage_id } : {}) };
}
