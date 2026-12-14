import assert from "node:assert/strict";
import test from "node:test";
import { editToolingRows, toolingCostNote, toolingRows } from "./plan-tooling.ts";
import type { Inputs } from "./simulation.ts";

test("a missing budget leaves a known total visible without implying it fits", () => {
  const note = toolingCostNote({ total_cents: 28080, over_target_cents: null });
  assert.match(note, /\$280\.80/);
  assert.match(note, /no target/i);
  assert.match(toolingCostNote({ total_cents: 0, over_target_cents: null }), /\$0\.00/);
  assert.match(toolingCostNote({ total_cents: null, over_target_cents: null }), /unknown/);
  assert.match(toolingCostNote({ total_cents: 28080, over_target_cents: 0 }), /meets/);
  assert.match(toolingCostNote({ total_cents: 28080, over_target_cents: 1080 }), /\$10\.80 above/);
});

function order(extra: Inputs = {}) {
  return {
    tooling: {
      accepted_pairs: { S: 60 },
      uses: [{ size: "S", id: "l", side: "L" }, { size: "S", id: "r", side: "R" }],
      options: [{ action: "refurbish", fee_cents: null, stop_min: 120, available_cycles: 360, restored_cycles: 15 }],
      target_cents_per_pair: null,
      ...extra,
    },
  };
}

function fields(...rows: Record<string, string>[]) {
  const data = new FormData();
  for (const row of rows) for (const [key, value] of Object.entries(row)) data.append(key, value);
  return data;
}

const medium = { new_size: " M ", new_pairs: "120" };
const replace = { new_action: "replace", new_stop: "0", new_cycles: "500", new_fee: "" };

test("the same order can compare two sizes and alternatives with no budget, fee or copied uses", () => {
  const draft = order();
  editToolingRows(draft, fields(medium, replace));
  assert.deepEqual(draft.tooling.accepted_pairs, { S: 60, M: 120 });
  assert.deepEqual(draft.tooling.uses, order().tooling.uses);
  assert.equal(draft.tooling.target_cents_per_pair, null);
  assert.deepEqual(draft.tooling.options, [
    order().tooling.options[0],
    { action: "replace", stop_min: 0, available_cycles: 500, fee_cents: null },
  ]);
});

test("distinct size IDs, zero costs and the entered alternatives survive a batch edit", () => {
  const draft = order();
  editToolingRows(draft, fields(
    { new_size: "٢٧ عريض", new_pairs: "1" }, { new_size: "__proto__", new_pairs: "2" },
    { ...replace, new_fee: "0" }, { ...replace, new_action: "second tool", new_fee: "15.01" },
  ));
  assert.deepEqual(Object.entries(draft.tooling.accepted_pairs), [["S", 60], ["٢٧ عريض", 1], ["__proto__", 2]]);
  assert.deepEqual(draft.tooling.options.map((row) => row.fee_cents), [null, 0, 1501]);
  editToolingRows(draft, fields({ drop_size: "__proto__", drop_action: "replace" }));
  assert.deepEqual(draft.tooling.accepted_pairs, { S: 60, "٢٧ عريض": 1 });
  assert.deepEqual(draft.tooling.options.map((row) => row.action), ["refurbish", "second tool"]);
});

test("duplicates and incomplete or out-of-range rows reject the whole edit", () => {
  const invalid: Record<string, string>[] = [
    { ...medium, new_size: "S " }, { ...medium, new_size: "" }, { ...medium, new_size: "د".repeat(161) },
    { ...medium, new_pairs: "0" }, { ...medium, new_pairs: "100000001" },
    { ...replace, new_action: "refurbish" }, { ...replace, new_action: "unknown" },
    { ...replace, new_stop: "" }, { ...replace, new_cycles: "-1" }, { ...replace, new_fee: "1.012" },
  ];
  for (const bad of invalid) {
    const draft = order();
    assert.throws(() => editToolingRows(draft, fields({ ...medium, new_size: "L" }, bad)));
    assert.deepEqual(draft, order());
  }
  assert.throws(() => editToolingRows(order(), fields(medium, medium)));
  assert.throws(() => editToolingRows(order(), fields(replace, replace)));
});

test("the maximum order keeps all sizes distinct and will not drop its last alternative", () => {
  const draft = order();
  const sizes = Array.from({ length: 99 }, (_, i) => ({ new_size: "EU " + i, new_pairs: "1" }));
  editToolingRows(draft, fields(...sizes, replace));
  assert.equal(toolingRows(draft)?.sizeSlots, 0);
  assert.throws(() => editToolingRows(draft, fields(medium)));
  assert.throws(() => editToolingRows(draft, fields({ drop_action: "refurbish" }, { drop_action: "replace" })));
  assert.equal(Object.keys(draft.tooling.accepted_pairs).length, 100);
  assert.equal(draft.tooling.options.length, 2);
});

test("linked sizes and routes stay put, including implicit routes and returned evidence", () => {
  const draft = order({
    accepted_pairs: { S: 60, M: 120, L: 1 }, pieces: { M: { left: 3, right: 2 } },
    options: [{ action: "refurbish" }, { action: "replace" }, { action: "reuse" }],
    order: "Trial", invoice_route: "replace", estimate_route: "refurbish",
  });
  assert.deepEqual(toolingRows(draft)?.removableSizes, ["L"]);
  assert.deepEqual(toolingRows(draft)?.removableActions, ["reuse"]);
  for (const drop_size of ["S", "M"]) assert.throws(() => editToolingRows(draft, fields({ drop_size })));
  for (const drop_action of ["replace", "refurbish"]) assert.throws(() => editToolingRows(draft, fields({ drop_action })));
  assert.throws(() => editToolingRows(order({ invoices: [{ id: "I" }] }), fields(replace)));
  assert.throws(() => editToolingRows({ ...draft, returns: {} }, fields({ drop_size: "L" })));
  assert.throws(() => editToolingRows(order(), fields({ drop_action: "refurbish" })));
});
