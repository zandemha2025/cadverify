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

test("an old calendar requires an explicit physical site without rewriting the saved inputs", async () => {
  const { editableCalendar } = await import("./simulation.ts");
  const saved = { spares: { calendar: { transport_min: 10 }, plants: [{ name: "Depot", site: "Y" }] } };
  const draft = editableCalendar(saved);
  assert.deepEqual(draft.spares, { ...saved.spares, calendar: { transport_min: 10, site: null } });
  const changed = applyEdits(draft, [[["spares", "calendar", "site"], "Z"]]);
  assert.deepEqual(changed.spares, { ...saved.spares, calendar: { transport_min: 10, site: "Z" } });
  assert.deepEqual(saved.spares.calendar, { transport_min: 10 });
  assert.equal(editableCalendar(changed), changed);
  const starter = { spares: { plants: [] } };
  assert.equal(editableCalendar(starter), starter);
});

test("a blank production readiness field stays unknown until the planner supplies a minute", async () => {
  const { editableCalendar } = await import("./simulation.ts");
  const saved = { tooling: { calendar: { ready: 0, due: 582 } } };
  const draft = editableCalendar(saved);
  assert.deepEqual(draft.tooling, { calendar: { ready: 0, due: 582, material_ready: null } });
  const changed = applyEdits(draft, [[["tooling", "calendar", "material_ready"], 0]]);
  assert.deepEqual(changed.tooling, { calendar: { ready: 0, due: 582, material_ready: 0 } });
  assert.deepEqual(saved.tooling.calendar, { ready: 0, due: 582 });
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

test("dated inputs preserve signed amounts and explicit order IDs without inventing a scope", async () => {
  const { exercises, formValue } = await import("./plan-exercises.ts");
  const cash = { candidates: [], flows: [{ day: 365, cents: -25 }] };
  const fields = new Map<string, string>();
  const record = () => (path: (string | number)[], _: string, kind?: string) =>
    fields.set(path.join("."), kind ?? "count");
  exercises({ portfolio: { cash } }, record);
  assert.equal(fields.get("portfolio.cash.flows.0.cents"), "integer");
  assert.equal(formValue("integer", "-25"), -25);
  assert.equal(fields.get("portfolio.cash.flows.0.day"), "count");
  assert.ok(!fields.has("portfolio.cash.flow_orders.0"));
  exercises({ portfolio: { cash: { ...cash, flow_orders: ["001"] } } }, record);
  assert.equal(fields.get("portfolio.cash.flow_orders.0"), "text");
  assert.equal(formValue("text", "001"), "001");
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

test("resource calendar changes preserve unrelated shifts and reject invalid slots", async () => {
  const { applyWindow } = await import("./simulation.ts");
  const draft = {
    portfolio: {
      calendars: { crew: [[0, 90]], machine: [[0, 120]] },
      commitments: [{ resource: "machine", start: 0, end: 10 }],
    },
  };
  const fields = new FormData();
  fields.set("window_resource", "crew");
  fields.set("window_mode", "reserve");
  fields.set("window_start", "90");
  fields.set("window_end", "90");
  assert.throws(() => applyWindow(draft, fields), /end after/);
  fields.set("window_end", "120");
  applyWindow(draft, fields);
  fields.set("window_mode", "shift");
  applyWindow(draft, fields);
  assert.deepEqual(draft.portfolio.calendars.crew, [
    [0, 90],
    [90, 120],
  ]);
  assert.deepEqual(draft.portfolio.commitments[1], { resource: "crew", start: 90, end: 120 });
  fields.set("window_mode", "release");
  fields.set("window_index", "0");
  assert.throws(() => applyWindow(draft, fields), /reservation/);
  fields.set("window_index", "1");
  applyWindow(draft, fields);
  fields.set("window_mode", "close");
  applyWindow(draft, fields);
  assert.deepEqual(draft.portfolio.commitments, [{ resource: "machine", start: 0, end: 10 }]);
  assert.deepEqual(draft.portfolio.calendars, { crew: [[0, 90]], machine: [[0, 120]] });
  fields.set("window_resource", "__proto__");
  assert.throws(() => applyWindow(draft, fields), /resource/);
});

test("posting history formats each side in the original currency, including unknown corrections", async () => {
  const { postingHistory } = await import("./simulation.ts");
  const trace = {
    from_version: 2,
    to_version: 3,
    actor_id: 1,
    changes: [
      { order: "one", field: "posted_cents", before: 166136, after: 166134 },
      { order: "one", field: "currency", before: "EUR", after: "USD" },
      { order: "two", field: "posted_cents", before: 0, after: null },
    ],
  };
  const inputs = {
    portfolio: {
      ledger: {
        lines: [
          { order: "one", currency: "USD" },
          { order: "two", currency: "USD" },
        ],
      },
    },
  };
  assert.deepEqual(
    postingHistory(inputs, trace.changes).map((row) => [row.before, row.after]),
    [
      ["€1,661.36", "$1,661.34"],
      ["EUR", "USD"],
      ["$0.00", "—"],
    ],
  );
});

test("a reservation, its consuming issue and its reversal keep independent source controls unchanged", async () => {
  const { addStockMovement } = await import("./simulation.ts");
  const source = { movement_count: 2, opening_units: 4, closing_units: 0 };
  const data: {
    spares: { stock: { location: string }; movements: Record<string, unknown>[]; source: typeof source };
  } = { spares: { stock: { location: "A" }, movements: [], source } };
  const fields = new FormData();
  fields.set("stock_kind", "reservation");
  fields.set("stock_ref", "lot-1");
  fields.set("stock_day", "5");
  fields.set("stock_units", "3");
  addStockMovement(data, fields);
  assert.throws(() => addStockMovement(data, fields), /already/);
  fields.set("stock_kind", "issue");
  fields.set("stock_ref", "line-1");
  fields.set("stock_hold", "lot-1");
  fields.set("stock_units", "2");
  addStockMovement(data, fields);
  fields.set("stock_kind", "reversal");
  fields.set("stock_ref", "rev-1");
  fields.set("stock_reverse", "line-1");
  addStockMovement(data, fields);
  assert.deepEqual(
    data.spares.movements.map(({ quantity, location, consumes, reverses }) => [
      quantity,
      location,
      consumes,
      reverses,
    ]),
    [
      [-3, "A", undefined, undefined],
      [-2, "A", "lot-1", undefined],
      [2, "A", undefined, "line-1"],
    ],
  );
  assert.deepEqual(source, { movement_count: 2, opening_units: 4, closing_units: 0 });
});

test("an occurrence is a link to a known component or assembly", async () => {
  const { editOccurrence } = await import("./simulation.ts");
  const data = {
    portfolio: { parts: [{ id: "tool" }], occurrences: [{ id: "one", child: "tool", parent: "assembly" }] },
  };
  const fields = new FormData();
  fields.set("part_action", "add");
  fields.set("part_ref", "two");
  fields.set("part_child", "missing");
  fields.set("part_parent", "station");
  assert.throws(() => editOccurrence(data, fields), /component/);
  fields.set("part_child", "assembly");
  editOccurrence(data, fields);
  assert.deepEqual(data.portfolio.occurrences[1], { id: "two", child: "assembly", parent: "station" });
  fields.set("part_action", "remove");
  fields.set("part_ref", "one");
  editOccurrence(data, fields);
  assert.deepEqual(data.portfolio.occurrences, [{ id: "two", child: "assembly", parent: "station" }]);
});
