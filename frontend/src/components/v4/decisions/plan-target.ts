import { titleCase } from "./domain.ts";
import { fromMinor, metricText, moneyOutput, type Metric, type SectorResult } from "./simulation.ts";

type Option = Pick<NonNullable<SectorResult["options"]>[number],
  "action" | "variance_cents" | "over_target_cents" | "total_cents">;

// The saved overage floors negative differences at zero. Only the signed variance
// distinguishes an order exactly on target from one that costs less.
export function orderTarget(row: Option) {
  const { variance_cents: gap, over_target_cents: excess, total_cents: total } = row;
  if (total == null || excess == null || !Number.isSafeInteger(total) || !Number.isSafeInteger(excess)) return null;
  if (excess < 0 || excess > total) return null;
  if (gap == null && excess === 0) {
    return { label: "excess cost", amount: moneyOutput(0), detail: "At or below target", text: "Order cost is at or below target." };
  }
  const difference = gap ?? excess;
  if (!Number.isSafeInteger(difference) || excess !== Math.max(0, difference)) return null;
  const detail = difference === 0 ? "On target" : difference < 0 ? "Below target" : "Above target";
  const text = difference === 0
    ? "Order cost matches the target."
    : moneyOutput(Math.abs(difference)) + (difference < 0 ? " below the order target." : " above the order target.");
  return { label: "target gap", amount: moneyOutput(difference), detail, text };
}

export function planMetric(m: Metric, options: Option[] = []) {
  const suffix = " over target";
  if (m.unit !== "USD" || !m.label.endsWith(suffix)) return { label: m.label, amount: metricText(m), source: m.source };
  const action = m.label.slice(0, -suffix.length);
  const option = options.find((row) => titleCase(row.action) === action);
  const target = option && m.value === fromMinor(option.over_target_cents) ? orderTarget(option) : null;
  if (!target) return { label: action + " · target gap", amount: "—", source: "Target comparison unavailable" };
  return {
    label: action + " · " + target.label,
    amount: target.amount,
    source: target.detail + " · Order total " + moneyOutput(option?.total_cents),
  };
}
