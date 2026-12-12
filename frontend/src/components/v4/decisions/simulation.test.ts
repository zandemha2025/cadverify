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

test("a controller can edit per-order postings and independent costs in the form", async () => {
  const { exercises } = await import("./plan-exercises.ts");
  const data = {
    portfolio: {
      ledger: { currency: "USD", lines: [{ order: "A", posted_cents: null }] },
      cash: {
        selected: "mill",
        candidates: [{ id: "mill", kind: "acquisition", annual_extras: { staffing: 0 } }],
      },
      parts: [{ id: "left", dimensions: "1 mm", hand: "L" }],
    },
  };
  const rows: string[] = [];
  exercises(data, () => (path) => rows.push(path.join(".")));
  for (const field of [
    "ledger.lines.0.posted_cents",
    "cash.candidates.0.annual_extras.staffing",
    "parts.0.hand",
  ])
    assert.ok(rows.includes("portfolio." + field), field);
});

test("false, unknown and zero retain their meaning in edited assumptions", async () => {
  const { formValue } = await import("./plan-exercises.ts");
  assert.equal(formValue("boolean", "false"), false);
  assert.equal(formValue("boolean", "true"), true);
  assert.equal(formValue("boolean", ""), null);
  assert.equal(formValue("amount", "0.00"), 0);
  assert.equal(formValue("text", "false"), "false");
});

test("inspection values follow the check identifier and keep the observed unit", async () => {
  const { inspectionComparisons } = await import("./simulation.ts");
  const points = [
    { id: "other", value: 9, unit: "um" },
    { id: "length", value: 0, unit: "inch", method: "gauge" },
  ];
  const inputs = {
    spares: {
      baseline: { checks: [{ id: "length", low: 29950, high: 30050, unit: "um" }] },
      evidence: { checks: points },
    },
  };
  const result = (status: string) =>
    inspectionComparisons(inputs, { inspection_results: [{ id: "length", status }] })[0];
  const differ = result("measurement scope differs");
  assert.equal(differ.observed, "0 inch");
  assert.equal(differ.required, "29950 to 30050 um");
  points.push({ id: "length", value: 7, unit: "inch" });
  const ambiguous = result("conflicting records");
  assert.equal(ambiguous.observed, null);
  assert.equal(ambiguous.required, null);
  points.splice(1);
  assert.equal(result("missing measurement").observed, null);
});
