import assert from "node:assert/strict";
import test from "node:test";
import type { Mapping } from "./api.ts";
import { mappedCosts, setCol } from "./import-columns.ts";

const preview: Mapping = {
  columns: { cost_per_100: 0, quantity: 1, file_name: 2, machine_hours: 3 },
  hours_unit: "min", date_order: "mdy", process_map: {}, test: true,
};

test("a per-hundred invoice keeps its price basis while the buyer maps another column", () => {
  const changed = setCol(preview, "date", "5");
  assert.deepEqual(mappedCosts(changed), ["cost_per_100"]);
  assert.equal(changed.columns.cost_per_100, 0);
  assert.equal(changed.test, true);
  assert.equal(preview.columns.date, undefined);
});

test("the buyer sees both detected price columns and can explicitly select just one", () => {
  const both = { ...preview, columns: { ...preview.columns, cost_total: 4 } };
  assert.deepEqual(mappedCosts(both), ["cost_per_100", "cost_total"]);
  const chosen = setCol(both, "cost_total", 4);
  assert.deepEqual(mappedCosts(chosen), ["cost_total"]);
  const moved = setCol(chosen, "cost_each", "0");
  assert.deepEqual(moved.columns, { cost_each: 0, quantity: 1, file_name: 2, machine_hours: 3 });
  assert.deepEqual(mappedCosts(setCol(both, "cost_per_100", "")), []);
});

test("changing a time column never changes an invoice unless the same column is selected", () => {
  const total = setCol(preview, "machine_hours_total", "3");
  assert.deepEqual(total.columns, { cost_per_100: 0, quantity: 1, file_name: 2, machine_hours_total: 3 });
  const moved = setCol(total, "machine_hours", "0");
  assert.deepEqual(moved.columns, { quantity: 1, file_name: 2, machine_hours: 0 });
});
