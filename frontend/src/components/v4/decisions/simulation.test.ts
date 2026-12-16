import test from "node:test";
import assert from "node:assert/strict";
import { applyEdits, calendarSlots, describeImpact, metricText, minor, shiftCalendar, type Metric } from "./simulation.ts";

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

test("planned site dates are editable on an existing plan without changing a stored worksheet", async () => {
  const { editableCalendar, finishCalendar } = await import("./simulation.ts");
  const saved = { tooling: { facility: { run_day: 4 } }, sheets: { sites: { csv: "saved" } } };
  const editable = editableCalendar(saved);
  const path = ["tooling", "facility"];
  assert.deepEqual(editable.tooling, { facility: { run_day: 4, order_day: null, transfer_day: null } });
  const untouched = applyEdits(editable, []);
  assert.equal(finishCalendar(untouched, saved), undefined);
  assert.deepEqual(untouched, saved);
  const updated = applyEdits(editable, [[[...path, "order_day"], 0], [[...path, "transfer_day"], 2]]);
  assert.equal(finishCalendar(updated, saved), undefined);
  assert.deepEqual(updated.tooling, { facility: { run_day: 4, order_day: 0, transfer_day: 2 } });
  const reversed = applyEdits(updated, [[[...path, "order_day"], 3]]);
  assert.equal(finishCalendar(reversed, updated)?.field, "transfer_day");
  const cleared = applyEdits(updated, [[[...path, "order_day"], null]]);
  assert.equal(finishCalendar(cleared, updated), undefined);
  assert.deepEqual(cleared.tooling, { facility: { run_day: 4, transfer_day: 2 } });
  assert.deepEqual(cleared.sheets, saved.sheets);
  assert.deepEqual(saved.tooling, { facility: { run_day: 4 } });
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

test("an unpriced invoice and an unreviewed insert can stay unknown during other edits", async () => {
  const { exercises, formValue } = await import("./plan-exercises.ts");
  const inputs = {
    tooling: {
      invoices: [{ id: "A", cents: null, currency: "CAD", accepted: 3 }],
      transfer: { reviewed_insert: null },
    },
  };
  const fields = new Map<string, unknown>();
  exercises(inputs, () => (path, _, kind = "count", optional = false) => {
    fields.set(path.join("."), [kind, optional, formValue(kind, "")]);
  });
  assert.deepEqual(fields.get("tooling.invoices.0.cents"), ["amount", true, null]);
  assert.deepEqual(fields.get("tooling.transfer.reviewed_insert"), ["text", true, null]);
  assert.deepEqual(fields.get("tooling.invoices.0.accepted"), ["count", false, null]);
  for (const key of [
    "rejected_left", "rejected_right", "scrap", "rework_min", "downtime_min",
    "due", "shipped", "scheduled_start", "actual_start",
  ])
    assert.deepEqual(fields.get("tooling.invoices.0." + key), ["count", true, null]);
});

test("invoice reconciliation leaves the route unknown until selected and preserves the saved receipt", async () => {
  const { editableConfirmations, invoiceComparison, readPath } = await import("./simulation.ts");
  const { exercises, fieldEdits } = await import("./plan-exercises.ts");
  const options = [{ action: "replace" }, { action: "refurbish" }];
  for (const order of [options, [...options].reverse()]) {
    const original = { tooling: { invoices: [{ id: "A", disputed: false, cancelled: false }], options: order } };
    const saved = { error_each_cents: 1 };
    const old = invoiceComparison(original, saved);
    assert.equal(old?.route, null);
    assert.equal(old?.sector.error_each_cents, null);
    assert.match(old?.hold ?? "", /invoice comparison route/i);
    assert.equal(saved.error_each_cents, 1);
    const draft = editableConfirmations(original);
    const path = ["tooling", "invoice_route"];
    assert.equal(readPath(draft, path), null);
    assert.equal(readPath(original, path), undefined);
    const fields: import("./plan-exercises.ts").Control[] = [];
    exercises(draft, () => (p, label, kind = "count", allowUnknown = false, choices) => {
      if (p.join(".") === path.join(".")) fields.push({ path: p, label, kind, allowUnknown, options: choices });
    });
    assert.deepEqual(fields, [{
      path, label: "Invoice comparison route", kind: "choice", allowUnknown: true, options: ["refurbish", "replace"],
    }]);
    const submit = (inputs: import("./simulation.ts").Inputs, value: string) => {
      const data = new FormData();
      data.set("plan_0_0", value);
      const changes = fieldEdits([{ label: "Invoice reconciliation", fields }], inputs, data, () => assert.fail());
      return applyEdits(inputs, changes);
    };
    const chosen = submit(draft, "refurbish");
    assert.deepEqual(invoiceComparison(chosen, saved), { route: "refurbish", sector: saved, hold: null });
    assert.equal(invoiceComparison(submit(chosen, ""), { error_each_cents: 0 })?.sector.error_each_cents, null);
  }
  assert.equal(invoiceComparison({ tooling: { options, invoices: [] } }, {}), null);
  const single = { tooling: { options: [options[0]], invoices: [{ id: "A" }] } };
  assert.equal(invoiceComparison(single, { error_each_cents: 0 })?.sector.error_each_cents, 0);
});

test("invoice facts suppress only unobserved counts from the saved calculation", async () => {
  const { invoiceComparison } = await import("./simulation.ts");
  const row = {
    id: "A", rejected_left: 0, rejected_right: 3, scrap: 0, due: 11, shipped: 11, scheduled_start: 9,
    actual_start: 9, rework_min: 10, downtime_min: 0,
  };
  const saved = {
    error_each_cents: 1, excluded_invoices: [{ id: "X", reason: "disputed" }], rejected_pieces: { L: 0, R: 3 },
    late_starts: 0, late_shipments: 0, discarded_cycles: 0, downtime_minutes: 0, rework_minutes: 10,
  };
  const frozen = structuredClone(saved);
  const check = (invoices: object[]) =>
    invoiceComparison({ tooling: { options: [{ action: "refurbish" }], invoices } }, saved)?.sector;
  assert.equal(check([row, row, { id: "X" }]), saved);
  const partial = { id: "B", rejected_left: null, rejected_right: 0, scheduled_start: 10, shipped: 11 };
  const withheld = check([row, partial, { id: "X" }]);
  assert.deepEqual(withheld, {
    ...saved, rejected_pieces: { L: null, R: 3 }, late_starts: null, late_shipments: null,
    discarded_cycles: null, downtime_minutes: null, rework_minutes: null,
  });
  assert.deepEqual(check([partial, row]), withheld);
  assert.deepEqual(check([{ id: "X" }])?.rejected_pieces, { L: null, R: null });
  assert.deepEqual(saved, frozen);
});

test("spare origin and stock amounts use the declared currency and distinguish unknown from zero", async () => {
  const { exercises, formValue } = await import("./plan-exercises.ts");
  const inputs = {
    spares: {
      cost: { currency: "SAR" },
      content: { total_cents: null, rows: [{ amount: null }, { amount: 12 }] },
      stock: { unit_value_cents: null, expedite_cents: null, loss_per_hour_cents: null },
    },
  };
  const fields = new Map<string, unknown>();
  exercises(inputs, () => (path, label, kind = "count", optional = false) => {
    if (kind === "amount")
      fields.set(path.join("."), [label.endsWith(" · SAR"), optional, formValue(kind, ""), formValue(kind, "0.00")]);
  });
  for (const name of [
    "content.total_cents",
    "content.rows.0.amount",
    "content.rows.1.amount",
    "stock.unit_value_cents",
    "stock.expedite_cents",
    "stock.loss_per_hour_cents",
  ])
    assert.deepEqual(fields.get("spares." + name), [true, true, null, 0], name);
});

test("blank stock policy fields do not require an invented date, rate or reorder point", async () => {
  const { exercises } = await import("./plan-exercises.ts");
  const stock = { expiry_day: null, carrying_bps: null, reorder_point: null, minimum_lot: 1 };
  const fields = new Map<string, boolean>();
  exercises({ spares: { stock } }, () => (path, _, __, optional = false) => {
    fields.set(path.join("."), optional);
  });
  for (const [key, value] of Object.entries(stock))
    assert.equal(fields.get("spares.stock." + key), value === null, key);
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

test("editing an old simulation asks for missing confirmations and preserves the recorded inputs", async () => {
  const { editableConfirmations } = await import("./simulation.ts");
  const original = {
    portfolio: { jobs: [{ id: "A" }, { id: "B", qualified: false, material_ready: 0 }], ledger: { disputed: true } },
    spares: { movements: [{ id: "x" }, { id: "y", confirmed: false }], cost: {}, source: { id: "import" } },
    sheets: { movements: { csv: "id\r\nx\r\n" } },
  };
  const before = structuredClone(original);
  const edit = editableConfirmations(original);
  assert.deepEqual(original, before);
  assert.deepEqual(edit, {
    portfolio: {
      jobs: [{ id: "A", qualified: null, material_ready: null }, { id: "B", qualified: false, material_ready: 0 }],
      ledger: { disputed: true, cancelled: null, comparable: null },
    },
    spares: {
      movements: [{ id: "x", confirmed: null }, { id: "y", confirmed: false }],
      cost: { comparable: null }, source: { id: "import", total_cents: null },
    },
    sheets: before.sheets,
  });
  assert.equal(editableConfirmations(edit), edit);
  const tooling = { tooling: { uses: [{ id: "x" }], invoices: [{ id: "bill" }], transfer: { received: true } } };
  assert.deepEqual(editableConfirmations(tooling), {
    tooling: {
      uses: [{ id: "x", match: null, fixture_revision: null, approved_fixtures: [] }],
      invoices: [{
        id: "bill", cancelled: null, disputed: null, rejected_left: null, rejected_right: null,
        scrap: null, rework_min: null, downtime_min: null, due: null, shipped: null,
        scheduled_start: null, actual_start: null,
      }], transfer: { received: true, state: null },
    },
  });
});

test("running an older plan reveals an unanswered confirmation on a later page", async () => {
  const { fieldEdits } = await import("./plan-exercises.ts");
  const jobs = Array.from({ length: 26 }, (_, i) => ({ qualified: i === 24 ? false : null }));
  const fields = jobs.map((_, i) => ({
    path: ["jobs", i, "qualified"], kind: "boolean" as const, label: "Job " + i, allowUnknown: false,
  }));
  const groups = [{ label: "Shared schedule", fields }];
  const data = new FormData();
  for (let i = 0; i < 24; i++) data.set("plan_0_" + i, "false");
  const shown: number[][] = [];
  const submit = () => fieldEdits(groups, { jobs }, data, (g, i) => shown.push([g, i]));
  assert.throws(submit, /answer/i);
  assert.deepEqual(shown, [[0, 25]]);
  data.set("plan_0_25", "true");
  const draft = applyEdits({ jobs }, submit());
  assert.equal(draft.jobs[0].qualified, false);
  assert.equal(draft.jobs[24].qualified, false);
  assert.equal(draft.jobs[25].qualified, true);
  assert.equal(jobs[25].qualified, null);
});

test("adding a receipt does not create an order or promise on day zero", async () => {
  const { addStockMovement } = await import("./simulation.ts");
  const data = { spares: { movements: [] as Record<string, unknown>[] } };
  const form = new FormData();
  form.set("stock_kind", "receipt");
  form.set("stock_day", "2");
  form.set("stock_units", "3");
  form.set("stock_confirmed", "yes");
  for (const [index, day] of ["", "0"].entries()) {
    form.set("stock_ref", String(index));
    form.set("stock_ordered", day);
    form.set("stock_promised", day);
    addStockMovement(data, form);
    const receipt = data.spares.movements[index];
    assert.equal(Object.hasOwn(receipt, "ordered_day"), !!day);
    assert.equal(Object.hasOwn(receipt, "promised_day"), !!day);
    if (day) assert.equal(receipt.ordered_day, 0);
    if (day) assert.equal(receipt.promised_day, 0);
  }
});

test("older receipts expose blank dates without assigning a type or changing a reversal", async () => {
  const { editableCalendar, finishCalendar } = await import("./simulation.ts");
  const issue = { id: "issue", day: 6, quantity: -1, confirmed: true };
  const receipt = { id: "receipt", day: 12, quantity: 1, confirmed: true };
  const undo = { id: "undo", day: 13, quantity: 1, reverses: "issue", confirmed: true };
  const saved = { spares: { movements: [issue, receipt, undo] } };
  const editable = editableCalendar(saved);
  assert.deepEqual(editable.spares, {
    movements: [issue, { ...receipt, ordered_day: null, promised_day: null }, undo],
  });
  const untouched = applyEdits(editable, []);
  assert.equal(finishCalendar(untouched, saved), undefined);
  assert.deepEqual(untouched, saved);
});

test("a saved receipt supports blank, day zero, correction and clearing with no phantom lead time", async () => {
  const { editableCalendar, finishCalendar } = await import("./simulation.ts");
  const { fieldEdits } = await import("./plan-exercises.ts");
  const movement = { id: "A", day: 2, kind: "receipt", quantity: 3, confirmed: true };
  const saved = { spares: { movements: [movement, { ...movement, id: "B", promised_day: null }] } };
  const fields = ["ordered_day", "promised_day"].map((key) => ({
    path: ["spares", "movements", 0, key], kind: "count" as const, label: key, allowUnknown: true,
  }));
  function submit(plan: Record<string, unknown>, order: string, promise: string) {
    const editable = editableCalendar(plan);
    const form = new FormData();
    form.set("plan_0_0", order);
    form.set("plan_0_1", promise);
    const edits = fieldEdits([{ label: "Inventory", fields }], editable, form, () => assert.fail());
    const next = applyEdits(editable, edits);
    assert.equal(finishCalendar(next, plan), undefined);
    return next;
  }
  assert.deepEqual(submit(saved, "", ""), saved);
  const updated = submit(saved, "0", "1");
  assert.deepEqual(updated.spares, {
    movements: [{ ...movement, ordered_day: 0, promised_day: 1 }, saved.spares.movements[1]],
  });
  assert.deepEqual(submit(updated, "", ""), saved);
  assert.deepEqual(saved.spares.movements[0], movement);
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
  assert.throws(() => addStockMovement(data, fields), /confirmed/);
  assert.equal(data.spares.movements.length, 0);
  fields.set("stock_confirmed", "yes");
  addStockMovement(data, fields);
  assert.equal(data.spares.movements[0].confirmed, true);
  assert.throws(() => addStockMovement(data, fields), /already/);
  fields.set("stock_kind", "issue");
  fields.set("stock_ref", "line-1");
  fields.set("stock_hold", "lot-1");
  fields.set("stock_units", "2");
  addStockMovement(data, fields);
  fields.set("stock_kind", "reversal");
  fields.set("stock_ref", "rev-1");
  fields.set("stock_reverse", "line-1");
  fields.set("stock_confirmed", "no");
  addStockMovement(data, fields);
  assert.equal(data.spares.movements[2].confirmed, false);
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

test("station messages keep the reported shortfall separate from an unknown amount", async () => {
  const { stationGaps } = await import("./simulation.ts");
  assert.deepEqual(stationGaps({}), []);
  assert.deepEqual(stationGaps({ overload_min: { mill: 0 } }), []);
  const longName = "فحص · " + "検査".repeat(45);
  assert.deepEqual(stationGaps({ overload_min: { mill: 10, operator: 1, [longName]: null, pack: 0 } }), [
    { station: "mill", detail: "10 minutes short" },
    { station: "operator", detail: "1 minute short" },
    { station: longName, detail: "Confirm job time and free minutes" },
  ]);
});

test("a planner can reach and correct the fixture for one pair without moving the family", async () => {
  const { exercises, fieldEdits } = await import("./plan-exercises.ts");
  const { fixtureChecks } = await import("./simulation.ts");
  const other = "幅 · " + "فحص".repeat(22);
  const uses = Array.from({ length: 104 }, (_, i) => ({
    id: "variant-" + i, fixture: i < 102 ? "F-02" : other,
    size: i < 102 ? "S" : "M", market: "NA", side: i % 2 ? "R" : "L",
  }));
  const inputs = { tooling: { uses } };
  const gap = { fixture: "F-02", uses: ["variant-102"], sizes: ["M"] };
  const checks = fixtureChecks(inputs, gap);
  assert.deepEqual(checks.map((r) => r.index), [102]);
  assert.equal(checks[0].id, "variant-102");
  assert.equal(checks[0].fixture, other);
  assert.deepEqual(fixtureChecks(inputs, { ...gap, uses: [] }).map((r) => r.index), [102]);
  assert.deepEqual(fixtureChecks(inputs, undefined), []);
  const fields: import("./plan-exercises.ts").Control[] = [];
  exercises(inputs, (name) => (path, label, kind = "count", allowUnknown = false) => {
    if (name === "Fixture assignments") fields.push({ path, label, kind, allowUnknown });
  });
  assert.equal(fields.length, 104);
  assert.equal(fields[102].label, "variant-102 · fixture ID");
  const form = new FormData();
  for (const index of [102, 103]) form.set("plan_0_" + index, "F-02");
  const changes = fieldEdits([{ label: "Fixture assignments", fields }], inputs, form, () => assert.fail());
  assert.equal(changes.length, 2);
  const corrected = applyEdits(inputs, changes);
  assert.equal(corrected.tooling.uses[103].fixture, "F-02");
  assert.deepEqual(corrected.tooling.uses.slice(0, 102), inputs.tooling.uses.slice(0, 102));
  assert.equal(inputs.tooling.uses[103].fixture, other);
});

test("each scheduled size carries setup once even when transferred in several batches", () => {
  const result = {
    assignments: [
      { id: "M", setup_min: 135, start: 0, end: 403, resources: ["machine", "tool"], batches: [
        { start: 0, end: 235, units: 50 }, { start: 235, end: 335, units: 50 }, { start: 335, end: 403, units: 34 },
      ] },
      { id: "S", setup_min: 15, start: 403, end: 552, resources: ["machine", "tool"], batches: [
        { start: 403, end: 518, units: 50 }, { start: 518, end: 552, units: 17 },
      ] },
    ],
    unbooked: [],
  };
  const rows = calendarSlots(result);
  assert.deepEqual(rows.map(r => r.setup_min), [135, 0, 0, 15, 0]);
  assert.deepEqual(rows.map(r => r.end - r.start), [235, 100, 68, 115, 34]);
  assert.ok(rows.every(r => r.setup_min <= r.end - r.start));
  assert.equal(rows.reduce((n, r) => n + r.end - r.start, 0), 552);
  const later = calendarSlots({ ...result, assignments: [
    { id: "A", start: 0, end: 12000, resources: ["tool"], setup_min: 10, batches: [
      { start: 0, end: 20, units: 1 }, { start: 11990, end: 12000, units: 1 },
    ] },
    { id: "B", start: 12000, end: 12020, resources: ["tool"], setup_min: 12 },
  ] });
  assert.deepEqual(later.filter(r => r.start >= 10080).map(r => r.setup_min), [0, 12]);
});
