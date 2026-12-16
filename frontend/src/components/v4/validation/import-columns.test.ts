import assert from "node:assert/strict";
import test from "node:test";
import type { Mapping } from "./api.ts";
import { mappedColumns, setCol, timeUnits } from "./import-columns.ts";

const preview: Mapping = {
  columns: { cost_per_100: 0, quantity: 1, file_name: 2, machine_hours: 3 },
  hours_unit: "min", date_order: "mdy", process_map: {}, test: true,
};

test("a per-hundred invoice keeps its price basis while the buyer maps another column", () => {
  const changed = setCol(preview, "date", "5");
  assert.deepEqual(mappedColumns(changed, "cost"), [{ key: "cost_per_100", column: 0 }]);
  assert.equal(changed.columns.cost_per_100, 0);
  assert.equal(changed.test, true);
  assert.equal(preview.columns.date, undefined);
});

test("the buyer sees both detected price columns and can explicitly select just one", () => {
  const both = { ...preview, columns: { ...preview.columns, cost_total: 4 } };
  assert.deepEqual(mappedColumns(both, "cost"), [{ key: "cost_per_100", column: 0 }, { key: "cost_total", column: 4 }]);
  const chosen = setCol(both, "cost_total", 4);
  assert.deepEqual(mappedColumns(chosen, "cost"), [{ key: "cost_total", column: 4 }]);
  const moved = setCol(chosen, "cost_each", "0");
  assert.deepEqual(moved.columns, { cost_each: 0, quantity: 1, file_name: 2, machine_hours: 3 });
  assert.deepEqual(mappedColumns(setCol(both, "cost_per_100", ""), "cost"), []);
});

test("seconds survive a price change, and both time columns stay visible until the buyer chooses", () => {
  const seconds = timeUnits.find(({ label }) => label === "Seconds");
  assert.equal(seconds?.unit, "s");
  const both: Mapping = { ...preview, hours_unit: "s", columns: { ...preview.columns, machine_hours_total: 5 } };
  const changed = setCol(both, "cost_total", 0);
  assert.equal(changed.hours_unit, seconds?.unit);
  assert.deepEqual(mappedColumns(changed, "time"), [{ key: "machine_hours", column: 3 }, { key: "machine_hours_total", column: 5 }]);
  const chosen = setCol(changed, "machine_hours_total", 5);
  assert.equal(chosen.hours_unit, "s");
  assert.deepEqual(mappedColumns(chosen, "time"), [{ key: "machine_hours_total", column: 5 }]);
  assert.deepEqual(mappedColumns(setCol(changed, "machine_hours", ""), "time"), []);
});

test("changing a time column never changes an invoice unless the same column is selected", () => {
  const total = setCol(preview, "machine_hours_total", "3");
  assert.deepEqual(total.columns, { cost_per_100: 0, quantity: 1, file_name: 2, machine_hours_total: 3 });
  const moved = setCol(total, "machine_hours", "0");
  assert.deepEqual(moved.columns, { quantity: 1, file_name: 2, machine_hours: 0 });
});
