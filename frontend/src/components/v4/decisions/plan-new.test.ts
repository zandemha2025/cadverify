import assert from "node:assert/strict";
import test from "node:test";
import { fullPlan, matchesFullPlan, planSections } from "./plan-new.ts";
import type { Sector, Simulation } from "./simulation.ts";

const spares = {
  title: "  Prüfung مركز  ", part: "Bracket", revision: "D", site: "1", duty: "label holder", geometry: "drawing-27",
  commodity: "plate", on_hand: "8", reserved: "3", review_day: "0", station: "Cut", quantity: "1", currency: "sar",
};
const tooling = {
  title: "Trial", style: "Track", season: "Winter", market: "EU", size: "38", revision: "1", intent: "trial",
  left_id: "sole-l", right_id: "sole-r", left_mesh: "cad-l", right_mesh: "cad-r", fixture: "F",
  site: "workshop", run_day: "4", serial: "100", tool_revision: "1", tool_site: "warehouse",
  rated: "400", counter: "240", reserved: "50", quantity: "100", shift_min: "480", committed_min: "60",
  minutes_per_start: "3", setup_min_per_size: "10", action: "reuse", stop_min: "15", available_cycles: "110",
  process: "inspection_fixture",
};
const movement = { movement_id: "job", movement_type: "issue", movement_day: "2", movement_units: "7" };

function fields(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}
function ready(sector: Sector, values: Record<string, string>, usage?: { id: string; version: number }) {
  const result = fullPlan(sector, fields(values), usage ?? null);
  if ("issue" in result) assert.fail(result.issue.message);
  return result;
}

test("fresh forms contain a unique field for every required value, with no default quantities", () => {
  for (const sector of ["spares", "tooling"] as const) {
    const names = planSections[sector].flatMap((section) => section.fields.map(([name]) => name));
    assert.equal(new Set(names).size, names.length);
    const blank = fullPlan(sector, new FormData(), null);
    assert.equal("issue" in blank && blank.issue.field, "title");
    const values = sector === "spares" ? spares : tooling;
    for (const field of Object.keys(values)) {
      assert.ok(names.includes(field), field);
      const failed = fullPlan(sector, fields({ ...values, [field]: " " }), null);
      assert.equal("issue" in failed && failed.issue.field, field);
    }
  }
});

test("spare quantities stand alone, cost and source stay unknown and assumed approvals stay empty", () => {
  const { title, request } = ready("spares", {
    ...spares, usage_id: "ignored", usage_version: "9", reviews: "ignored", status: "approved", sheets: "ignored",
  });
  assert.equal(title, "Prüfung مركز");
  assert.deepEqual(Object.keys(request).sort(), ["inputs", "sector"]);
  assert.deepEqual(request.inputs.portfolio, { calendars: {}, jobs: [] });
  assert.ok("spares" in request.inputs);
  const part = request.inputs.spares;
  assert.deepEqual(part.stock, { on_hand: 8, reserved: 3, events: [] });
  assert.equal(part.baseline.drawing, "D");
  assert.equal(part.baseline.specification, null);
  assert.equal(part.source, null);
  assert.equal(part.content.total_cents, null);
  assert.deepEqual(part.jobs, [{ Cut: null }]);
  assert.deepEqual(part.free_minutes, { Cut: null });
  assert.deepEqual(part.cost, {
    quantity: 1, currency: "SAR", comparable: false, baseline_cents: null,
    freight_cents: null, qualification_cents: null, price_cents: null,
  });
  assert.deepEqual(part.scope.allowed, []);
  assert.deepEqual(part.plants, []);
  assert.deepEqual(part.movements, []);
});

test("a partial movement never posts by accident and an unconfirmed receipt remains unconfirmed", () => {
  const issue = fullPlan("spares", fields({ ...spares, ...movement }), null);
  assert.equal("issue" in issue && issue.issue.field, "confirmed");
  for (const [movement_type, confirmed, sign] of [["issue", "yes", -1], ["receipt", "no", 1]] as const) {
    const { request } = ready("spares", { ...spares, ...movement, confirmed, movement_type });
    assert.ok("spares" in request.inputs);
    assert.deepEqual(request.inputs.spares.movements, [
      { id: "job", day: 2, kind: movement_type, quantity: sign * 7, confirmed: confirmed === "yes" },
    ]);
  }
});

test("a fixture plan keeps distinct sides and unknown costs, qualification and transfer", () => {
  const { request } = ready("tooling", { ...tooling, paired_yield_percent: "80", sides: "both" });
  assert.ok("tooling" in request.inputs);
  const item = request.inputs.tooling;
  assert.equal(item.paired_yield_percent, 80);
  assert.deepEqual(item.accepted_pairs, { "38": 100 });
  assert.equal(item.transfer, null);
  assert.equal(item.facility.status, "unknown");
  assert.equal(item.facility.expires, null);
  assert.deepEqual(item.tool.enabled_sides, ["L", "R"]);
  assert.deepEqual(item.uses.map((row) => [row.id, row.mesh, row.side, row.match, row.approved_fixtures]), [
    ["sole-l", "cad-l", "L", "missing", []], ["sole-r", "cad-r", "R", "missing", []],
  ]);
  assert.equal(item.cost_cents_per_start, null);
  assert.equal(item.setup_cents_per_size, null);
  assert.equal(item.target_cents_per_pair, null);
  assert.equal(item.options[0].fee_cents, null);
  assert.deepEqual(item.applicability, { required: [], lot: null, edition: null });
  assert.deepEqual(item.evidence, []);
});

test("planned order and transfer days keep day zero distinct from an unknown date", () => {
  for (const [order_day, transfer_day] of [["", ""], ["0", ""], ["", "0"], ["0", "4"]]) {
    const { request } = ready("tooling", { ...tooling, order_day, transfer_day });
    assert.ok("tooling" in request.inputs);
    const { facility } = request.inputs.tooling;
    assert.equal(Object.hasOwn(facility, "order_day"), !!order_day);
    assert.equal(Object.hasOwn(facility, "transfer_day"), !!transfer_day);
    if (order_day) assert.equal(facility.order_day, Number(order_day));
    if (transfer_day) assert.equal(facility.transfer_day, Number(transfer_day));
    assert.equal(facility.status, "unknown");
  }
});

test("planned site dates identify a bad order or transfer before submission", () => {
  for (const [order_day, transfer_day, field] of [
    ["-1", "4", "order_day"], ["0", "0.5", "transfer_day"], ["3", "2", "transfer_day"],
    ["5", "", "order_day"], ["", "5", "transfer_day"],
  ]) {
    const row = fullPlan("tooling", fields({ ...tooling, order_day, transfer_day }), null);
    assert.equal("issue" in row && row.issue.field, field);
  }
});

test("an explicit zero differs from unknown and a blank yield never becomes a percentage", () => {
  const { request } = ready("tooling", { ...tooling, target: "0", setup_cost: "0.29", fee: "0" });
  assert.ok("tooling" in request.inputs);
  const item = request.inputs.tooling;
  assert.equal(item.target_cents_per_pair, 0);
  assert.equal(item.setup_cents_per_size, 29);
  assert.equal(item.options[0].fee_cents, 0);
  assert.equal(item.paired_yield_percent, null);
  assert.deepEqual(item.tool.enabled_sides, []);
});

test("invalid or out-of-range assumptions focus the value that needs repair", () => {
  for (const [field, bad] of [
    ["title", "界".repeat(161)], ["style", "a\tb"], ["quantity", "0"], ["counter", "-1"],
    ["run_day", "1e3"], ["reserved", "100000001"], ["paired_yield_percent", "101"], ["target", "0.001"],
    ["fee", "10000000000.01"], ["intent", "approved"], ["right_id", tooling.left_id], ["minutes_per_start", "1.5"],
  ]) {
    const result = fullPlan("tooling", fields({ ...tooling, [field]: bad }), null);
    assert.equal("issue" in result && result.issue.field, field);
  }
  const { title } = ready("spares", { ...spares, title: "🌱".repeat(160), on_hand: "100000000" });
  assert.equal([...title].length, 160);
});

test("job and resource window are optional together, unknown material keeps work on hold", () => {
  const job = {
    resource: "Line B", job: "Cutting", window_start: "5", window_end: "90", ready: "0", due: "60",
    duration: "10", qualified: "no",
  };
  const { request } = ready("spares", { ...spares, ...job });
  assert.deepEqual(request.inputs.portfolio, {
    calendars: { "Line B": [[5, 90]] },
    jobs: [{ id: "Cutting", resources: ["Line B"], minutes: 10, ready: 0, due: 60, qualified: false, material_ready: null }],
  });
  for (const [key, value] of [["window_end", "5"], ["qualified", ""], ["resource", ""]]) {
    const issue = fullPlan("spares", fields({ ...spares, ...job, [key]: value }), null);
    assert.equal("issue" in issue && issue.issue.field, key);
  }
});

test("the result must match every assumption and the live reference before it reaches the editor", () => {
  const { request } = ready("spares", spares, { id: "design", version: 3 });
  assert.equal(request.usage_id, "design");
  assert.equal(request.usage_version, 3);
  const receipt = {
    ...request, report: { portfolio: {}, sector: {}, status: "hold" },
    synthetic: true, input_sha256: "a".repeat(64), result_sha256: "b".repeat(64),
  } as Simulation;
  assert.equal(matchesFullPlan(receipt, request), true);
  for (const change of [
    { usage_version: 4 }, { usage_id: null }, { sector: "tooling" }, { synthetic: false },
    { input_sha256: "" }, { report: { portfolio: null } },
    { inputs: ready("spares", { ...spares, on_hand: "9" }).request.inputs },
    { inputs: { ...request.inputs, returns: {} } },
  ]) assert.equal(matchesFullPlan({ ...receipt, ...change } as Simulation, request), false);
});
