import assert from "node:assert/strict";
import { workshop } from "../src/lib/site/product-demo.ts";
import { routeResources } from "../src/components/v4/part/resources.ts";

export function checkWorkshop(machine, geometry, prices, saved) {
  const { x, y, z } = machine.capabilities;
  assert.deepEqual([x, y, z], workshop.printer);
  assert.equal(machine.name, "Workshop printer");
  const part = geometry.bounding_box_mm;
  assert.deepEqual(part.map(Math.round), workshop.housing);
  assert(part.every((n, i) => n > 0 && n <= workshop.printer[i]));
  const order = workshop.units;
  const pick = saved.decision.options[order].in_house;
  assert.equal(pick.process, "fdm");
  assert.equal(pick.machine, machine.name);
  assert.equal(pick.machine_count, 1);
  const matches = rows => rows.filter(row =>
    row.quantity === order && row.process === pick.process && row.material === pick.material &&
    Number.isFinite(row.unit_cost_usd) && row.unit_cost_usd === pick.unit_cost_usd);
  const rows = matches(saved.estimates);
  assert.equal(rows.length, 1);
  assert.deepEqual(matches(prices), rows);
  const { hoursRun, hoursEach } = routeResources(rows[0], null);
  assert(Number.isFinite(hoursRun) && Number.isFinite(hoursEach));
  assert.equal(Math.round(hoursRun), workshop.runHours);
  return { partMm: part, printerMm: [x, y, z], units: order, hoursEach, hoursRun };
}
