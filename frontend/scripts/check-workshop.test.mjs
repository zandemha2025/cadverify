import assert from "node:assert/strict";
import test from "node:test";
import { checkWorkshop } from "./check-workshop.mjs";

test("the printer, selected process, lot size, geometry and duration all refer to the same saved check", () => {
  const printer = { name: "Workshop printer", capabilities: { x: 256, y: 256, z: 256 } };
  const geometry = { bounding_box_mm: [95, 84.82, 28] };
  const pick = { machine: printer.name, machine_count: 1, process: "fdm", material: "PLA", unit_cost_usd: 14.37 };
  const estimate = { ...pick, quantity: 100, drivers: [{ name: "cycle_time", value: 1.13, unit: "hr" }] };
  const saved = { decision: { options: { 100: { in_house: pick } } }, estimates: [estimate] };
  const check = () => checkWorkshop(printer, geometry, [estimate], saved);
  assert.equal(Math.round(check().hoursRun), 113);
  for (const [row, key, change] of [[geometry, "bounding_box_mm", [94, 85, 28]], [printer.capabilities, "x", 260],
    [estimate.drivers[0], "value", 0.79], [estimate.drivers[0], "unit", "min"], [pick, "machine", "Elsewhere"],
    [pick, "machine_count", 2], [pick, "unit_cost_usd", 14.3701], [pick, "material", "ABS"], [estimate, "quantity", 101],
    [saved, "estimates", [{ ...estimate, drivers: [] }]], [saved, "estimates", [estimate, estimate]]]) {
    const previous = row[key];
    row[key] = change;
    assert.throws(check, assert.AssertionError);
    row[key] = previous;
  }
});
