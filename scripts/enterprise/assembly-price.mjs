import assert from "node:assert/strict";

// Occurrences already include repeats. Annual builds change the rates, not the count per assembly.
export function assemblyPrice({ per_part }) {
  assert(per_part.length > 0);
  assert.equal(new Set(per_part.map(row => row.id)).size, per_part.length);
  const total = per_part.reduce((sum, row) => {
    const cost = row.should_cost;
    const amount = row.cots?.buy_price_usd ??
      cost?.estimates.find(e => e.process === cost.make_now_process)?.unit_cost_usd;
    assert(Number.isFinite(amount) && amount > 0, "Every occurrence needs its own finished price");
    return sum + amount;
  }, 0);
  return total.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 6 });
}
