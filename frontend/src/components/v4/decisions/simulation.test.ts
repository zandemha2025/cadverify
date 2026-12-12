import test from "node:test";
import assert from "node:assert/strict";
import { applyEdits, describeImpact, metricText, minor, shiftCalendar, type Metric } from "./simulation.ts";

test("preserve an unknown price and reject fractional cents or a stale field", () => {
  const example = { price: null, offers: [{ fee: 1020 }], site: "X" };
  const draft = applyEdits(example, [
    [["price"], null],
    [["offers", 0, "fee"], minor("0.29")],
  ]);
  assert.deepEqual(draft, { price: null, offers: [{ fee: 29 }], site: "X" });
  assert.equal(example.offers[0].fee, 1020);
  assert.equal(minor("79.20"), 7920);
  assert.equal(minor(""), null);
  assert.throws(() => minor("1.999"));
  assert.throws(() => minor("1e3"));
  assert.throws(() => applyEdits(example, [[["offers", 3, "fee"], 0]]));
  assert.throws(() => applyEdits(example, [[["__proto__", "site"], "WRONG"]]));
});
test("do not lose a delayed job between revisions or describe a missing amount as zero", () => {
  const old = { assignments: [{ id: "order-2", start: 80, end: 260, resources: ["mill"] }], unbooked: [] };
  assert.deepEqual(describeImpact(old, { assignments: [], unbooked: [{ id: "order-2", reason: "mill" }] }), [
    "order-2 no longer fits. Mill.",
  ]);
  assert.equal(metricText({ value: null, unit: "USD" } as Metric), "—");
  assert.equal(metricText({ value: "0", unit: "USD" } as Metric), "$0.00");
  assert.equal(shiftCalendar(10080), "Day 8 · 00:00");
});

test("a week with a shutdown or only a shift stays selectable", async () => {
  const { calendarWeeks } = await import("./simulation.ts");
  const base = { assignments: [], unbooked: [] };
  assert.deepEqual(
    calendarWeeks(base, {
      calendars: {
        mill: [
          [0, 10080],
          [30240, 40320],
        ],
      },
      commitments: [{ resource: "mill", start: 10080, end: 10300 }],
    }),
    [0, 1, 3],
  );
});

test("repeated previews target the same next exception version", async () => {
  const { nextException } = await import("./simulation.ts");
  const first = nextException(2);
  assert.deepEqual(first, { version: 3, apply_to: 3 });
  assert.deepEqual(nextException(2), first);
  assert.deepEqual(nextException(), { version: 1, apply_to: 1 });
});
