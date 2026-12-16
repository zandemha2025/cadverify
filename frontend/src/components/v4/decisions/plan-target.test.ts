import test from "node:test";
import assert from "node:assert/strict";
import { orderTarget, planMetric } from "./plan-target.ts";
import type { Metric } from "./simulation.ts";

const metric: Metric = {
  label: "Refurbish over target", value: "0.00", unit: "USD", source: "Total less target",
  scope: "Site Y · day 10", denominator: "180 accepted pairs", reason: null,
};
const repair = { action: "refurbish", total_cents: 27000, variance_cents: 0, over_target_cents: 0 };

test("an order that misses week one can still match its cost target", () => {
  assert.deepEqual(planMetric(metric, [repair]), {
    label: "Refurbish · target gap", amount: "$0.00", source: "On target · Order total $270.00",
  });
  assert.equal(orderTarget(repair)?.text, "Order cost matches the target.");
});

test("zero excess preserves a negative gap and cannot borrow another option", () => {
  const below = { ...repair, total_cents: 26930, variance_cents: -70 };
  const above = { ...repair, total_cents: 28080, variance_cents: 1080, over_target_cents: 1080 };
  assert.equal(orderTarget(below)?.text, "$0.70 below the order target.");
  assert.equal(orderTarget(above)?.text, "$10.80 above the order target.");
  assert.equal(planMetric(metric, [above]).amount, "—");
  assert.deepEqual(planMetric(metric, [{ ...above, action: "replace" }, below]), {
    label: "Refurbish · target gap", amount: "-$0.70", source: "Below target · Order total $269.30",
  });
  assert.deepEqual(planMetric({ ...metric, value: "10.80" }, [above]), {
    label: "Refurbish · target gap", amount: "$10.80", source: "Above target · Order total $280.80",
  });
});

test("unknown costs, conflicting amounts and older records never imply exact agreement", () => {
  assert.equal(planMetric({ ...metric, value: null }, [repair]).amount, "—");
  assert.equal(planMetric(metric, []).amount, "—");
  for (const row of [
    { ...repair, total_cents: null },
    { ...repair, over_target_cents: null },
    { ...repair, variance_cents: 25 },
    { ...repair, variance_cents: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    assert.equal(planMetric(metric, [row]).amount, "—");
    assert.equal(orderTarget(row), null);
  }
  assert.deepEqual(planMetric(metric, [{ ...repair, variance_cents: undefined }]), {
    label: "Refurbish · excess cost", amount: "$0.00", source: "At or below target · Order total $270.00",
  });
  assert.deepEqual(planMetric({ ...metric, label: "Free time", value: "390", unit: "min", source: "Shift less commitments" }, [repair]), {
    label: "Free time", amount: "390 min", source: "Shift less commitments",
  });
});
