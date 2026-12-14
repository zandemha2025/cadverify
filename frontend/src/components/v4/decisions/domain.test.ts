import assert from "node:assert/strict";
import { test } from "node:test";
import {
  dueLabel,
  exactMoney,
  explain,
  inspectionBlocksApproval,
  queueQuery,
  requiredInputs,
  routeDiagnostics,
  type Snapshot,
} from "./domain.ts";

test("the queue never changes tenant, includes only supported filters and keeps leading zeroes", () => {
  const q = queueQuery(
    "org_id=foreign&program=001&site=%D8%B9&owner=0&part=bad&reason=expired&role=admin&usage=X&due_before=2026-02-30",
  );
  assert.equal(q, "program=001&site=%D8%B9&reason=expired&role=admin");
  assert.equal(queueQuery("due_before=2028-02-29&owner=42"), "owner=42&due_before=2028-02-29");
  assert.equal(queueQuery("site=one&site=two&status=nope&owner=-2"), "");
  const part = "1".repeat(64);
  assert.equal(queueQuery("part=" + part), "mesh_hash=" + part);
});

test("calendar due dates do not slip when clocks change", () => {
  assert.equal(dueLabel("2026-03-08", "2026-03-07"), "Due tomorrow");
  assert.equal(dueLabel("2026-11-01", "2026-11-03"), "2 days overdue");
  assert.equal(dueLabel("2026-11-01", "2026-11-01"), "Due today");
  assert.equal(dueLabel(null, "2026-11-01"), "No due date");
});

test("compute no missing or incomparable prices and format by the currency's own minor unit", () => {
  assert.equal(exactMoney(null, "USD"), "—");
  assert.equal(exactMoney("", "USD"), "—");
  assert.equal(exactMoney("0", "USD"), "$0.00");
  assert.equal(exactMoney("0.005", "USD"), "$0.01");
  assert.equal(exactMoney("19.9", "JPY"), "¥20");
  assert.equal(exactMoney("1.4", "XXX"), "—");
  assert.deepEqual(requiredInputs({ quantity: 1, material: "steel" }), ["process", "tolerance"]);
});

test("a frozen route can explain a hold without supplying a price", () => {
  const snapshot = {
    inputs: { process: "cnc_5axis", quantity: 10 },
    result: {
      estimates: [
        { quantity: 1, process: "cnc_5axis", unit_cost_usd: 3 },
        { quantity: 10, process: "cnc_3axis", unit_cost_usd: 4 },
        { quantity: 10, process: "cnc_5axis", unit_cost_usd: 8, missing_operations: ["finishing"] },
      ],
    },
  } as Snapshot;
  const diagnostics = routeDiagnostics(snapshot);
  assert.deepEqual(diagnostics?.missing_operations, ["finishing"]);
  assert.ok(diagnostics && !("unit_cost_usd" in diagnostics));
  assert.equal(routeDiagnostics({ ...snapshot, reference_only: true }), null);
  assert.equal(routeDiagnostics({ ...snapshot, inputs: { quantity: 5, process: "cnc_5axis" } }), null);
});

test("provide a recovery path, never echo raw or private request bodies", () => {
  assert.match(explain(409, {}), /changed/);
  assert.match(explain(404, {}), /access/);
  assert.doesNotMatch(explain(500, { detail: "server SQL" }), /SQL/);
  assert.equal(
    explain(422, {
      detail: [{ loc: ["body", "requirements", "quantity"], msg: "not a number", input: "sensitive" }],
    }),
    "Quantity — not a number",
  );
});

test("UTC expiry never moves across time zones and exact decimals retain their final cent", async () => {
  const { utcInput, worksheet, worksheetTotal } = await import("./domain.ts");
  assert.equal(utcInput("2026-11-01T01:30"), "2026-11-01T01:30:00.000Z");
  assert.equal(utcInput("2026-11-31T01:30"), null);
  assert.equal(exactMoney("9007199254740993.11", "USD"), "$9,007,199,254,740,993.11");
  const costs = {
    material: "10",
    cutting: "2",
    fit_up: "1",
    joining: "3",
    consumables: "1",
    finishing: "0",
    inspection_cost: "1",
    overhead: "2",
  };
  assert.deepEqual(await worksheet(costs), {
    total: "20.000000",
    hash: "ee966a385bb42992c6e08e5903f0f603271c6d52af409d6f286a55ec52de8397",
  });
  assert.equal(await worksheet({ ...costs, inspection_cost: "0" }), null);
  assert.equal(await worksheet({ ...costs, overhead: "" }), null);
  assert.equal(await worksheet({ ...costs, material: "1e7" }), null);
  assert.equal(await worksheet({ ...costs, finishing: "0.0000005" }), null);
  assert.equal((await worksheet({ ...costs, consumables: "1.000001" }))?.total, "20.000001");
  assert.equal(worksheetTotal({ ...costs, material: "11.123456" }), "21.123456");
  assert.equal(worksheetTotal({ ...costs, material: "9999999989.999999" }), "9999999999.999999");
  assert.equal(worksheetTotal({ ...costs, finishing: "" }), null);
  assert.equal(worksheetTotal({ ...costs, joining: "0", cutting: "5" }), null);
});

test("lot review requires the same current evidence as the frozen decision", () => {
  const receipt = {
    status: "current",
    required: true,
    blocked: false,
    reason: null,
    evidence_sha256: "a".repeat(64),
  } as const;
  const none = { ...receipt, status: "not_required", required: false, evidence_sha256: null } as const;
  assert(!inspectionBlocksApproval(undefined, none));
  assert(!inspectionBlocksApproval(none, none));
  assert(!inspectionBlocksApproval(receipt, receipt));
  assert(inspectionBlocksApproval(receipt, undefined));
  assert(inspectionBlocksApproval(undefined, receipt));
  assert(inspectionBlocksApproval(receipt, none));
  assert(inspectionBlocksApproval(receipt, { ...receipt, evidence_sha256: "b".repeat(64) }));
  assert(inspectionBlocksApproval(receipt, { ...receipt, status: "held", blocked: true }));
  assert(inspectionBlocksApproval({ ...receipt, status: "missing", blocked: true }, receipt));
  assert(inspectionBlocksApproval({ ...receipt, evidence_sha256: null }, { ...receipt, evidence_sha256: null }));
  assert.equal(queueQuery("reason=quality"), "reason=quality");
});
