import assert from "node:assert/strict";
import test from "node:test";
import type { CostEstimate, CostReport } from "@/lib/api";
import { buildMethods, chartModel, cheapestAt, methodWhy, otherQtyNote } from "./model.ts";

function price(process: string, unit: number, changes: Record<string, unknown> = {}) {
  return {
    process, quantity: 25, material: "6061-T6 Aluminum", unit_cost_usd: unit,
    drivers: [], dfm_ready: true, dfm_verdict: "pass",
    qty_model: { v: 1, once_usd: 0, per_part_usd: unit, machine_usd: 0, learning_usd: 0 },
    ...changes,
  } as CostEstimate;
}

function methods(...estimates: CostEstimate[]) {
  const cost = { material_class: "aluminum", estimates } as CostReport;
  return buildMethods({ cost, validation: null, machines: [] });
}

test("a blank cannot win the chart, current price or another quantity", () => {
  const part = price("cnc_3axis", 51.44);
  const partial = price("investment_casting", 15.86, {
    operation_scope: { output: "near_net_blank", required: ["machine", "finish_machining"] },
    route_complete: false, missing_operations: ["finish_machining"], line_items: { machine: 15.86 },
  });
  const rows = methods(partial, part);
  assert.equal(cheapestAt(rows, 25)?.code, "cnc_3axis");
  assert.equal(otherQtyNote(rows, [25], "100").value, 51.44);
  assert.deepEqual(chartModel(rows, [25], 25, null, null).lines.map((l) => l.code), ["cnc_3axis"]);
  assert.match(methodWhy(rows.find((m) => m.code === "investment_casting")!, "aluminum"), /finish machining/i);
});

test("a stale flag cannot price a missing operation or erase the valid lot", () => {
  const priced = price("cnc_3axis", 37, { quantity: 100 });
  for (const value of [undefined, -1, null, Infinity, Number.NaN, "0"]) {
    const damaged = price("cnc_3axis", 12, {
      operation_scope: { required: ["machine", "inspection"] },
      route_complete: true, missing_operations: [], line_items: { machine: 12, inspection: value },
    });
    const rows = methods(damaged, priced);
    assert.equal(cheapestAt(rows, 25), null);
    assert.equal(cheapestAt(rows, 100)?.code, "cnc_3axis");
  }
});

test("legacy prices survive, explicit exclusions and unreadable records stay out", () => {
  const old = price("cnc_3axis", 40);
  assert.equal(cheapestAt(methods(old), 25)?.code, "cnc_3axis");
  for (const flags of [
    { route_complete: false }, { missing_operations: ["inspection"] },
    { finish_machining_excluded: { once_usd: 99 } }, { operation_scope: null },
    { operation_scope: { required: [] } }, { operation_scope: { required: ["machine"] } },
    { operation_scope: { output: "near_net_blank", required: ["machine"] }, line_items: { machine: 1 } },
  ]) {
    assert.equal(cheapestAt(methods(price("investment_casting", 1, flags)), 25), null);
  }
});
