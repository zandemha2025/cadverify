import test from "node:test";
import assert from "node:assert/strict";
import type { Usage } from "./domain.ts";
import {
  activeDecision,
  currentSelection,
  batchMatches,
  demandSummary,
  batchLine,
  type BatchResult,
} from "./batch.ts";
const row = {
  id: "use-1",
  version: 2,
  requirements_hash: "x",
  mesh_hash: "file1",
  org_id: "a",
  decision: { id: "prior", status: "reviewed" },
} as Usage;
test("batch identity includes an existing snapshot even when requirements have not changed", () => {
  assert.deepEqual(batchLine(row), { usage_id: "use-1", expected_version: 2, expected_decision_id: "prior" });
  assert.equal(activeDecision({ ...row, decision: null }), null);
  assert.equal(activeDecision({ ...row, decision: { ...row.decision!, status: "superseded" } }), null);
});
test("the summary validates results against the input identities, not just the file count", () => {
  const rows = [row, { ...row, id: "use-2" }];
  const decisions = rows.map((item) => ({
    id: "new-" + item.id,
    version: item.version,
    snapshot_hash: "hash",
    snapshot: {
      org_id: item.org_id,
      usage_id: item.id,
      version: item.version,
      requirements_hash: item.requirements_hash,
      mesh_hash: item.mesh_hash,
    },
  }));
  const response = { files: 1, decisions } as unknown as BatchResult;
  assert.ok(batchMatches(rows, response));
  for (const sample of [
    { ...response, files: 2 },
    { ...response, decisions: response.decisions.slice(1) },
    { ...response, decisions: response.decisions.toReversed() },
    { ...response, decisions: [response.decisions[0], response.decisions[0]] },
  ]) {
    assert.equal(batchMatches(rows, sample), false);
  }
  for (const changed of [
    { org_id: "other" },
    { requirements_hash: "changed" },
    { id: "other" },
    { mesh_hash: "other" },
    { version: 3 },
  ])
    assert.equal(batchMatches([row, { ...rows[1], ...changed }], response), false);
});
test("assembly demand preserves exact whole units and never double-counts a flat entry", () => {
  assert.equal(
    demandSummary({
      demand_basis: "bom",
      demand_year: 2032,
      bom_roots_per_year: 12,
      units_per_parent: 4,
      parent_assembly: "A",
    }),
    "48 units in 2032",
  );
  assert.equal(
    demandSummary({
      demand_basis: "bom",
      demand_year: 2032,
      bom_roots_per_year: 2147483647,
      units_per_parent: 2147483647,
      parent_assembly: "A",
    }),
    "4,611,686,014,132,420,609 units in 2032",
  );
  assert.equal(demandSummary({ demand_basis: "flat", demand_year: 2032, annual_volume: 1 }), "1 unit in 2032");
  for (const data of [
    { annual_volume: 50 },
    { demand_basis: "bom", demand_year: 2032, annual_volume: 50, units_per_parent: 4, bom_roots_per_year: 50 },
    { demand_basis: "repair", annual_volume: 30 },
    { demand_basis: "flat", demand_year: 2070 },
  ])
    assert.equal(demandSummary(data), null);
});

test("refresh retains the chosen order and drops withdrawn or replaced work", () => {
  const first = { ...row, active: true, permissions: ["write"] } as Usage;
  const second = { ...first, id: "use-2" };
  const refreshed = { ...first, source_time: "new" };
  assert.deepEqual(currentSelection([first, second], [second, refreshed]), [refreshed, second]);
  for (const change of [
    { version: 3 },
    { mesh_hash: "beta" },
    { requirements_hash: "other" },
    { decision: { ...first.decision!, id: "replacement" } },
    { active: false },
    { permissions: ["read"] },
    { org_id: "b" },
    { id: "another" },
  ]) {
    const incoming = { ...refreshed, ...change } as Usage;
    assert.deepEqual(currentSelection([first, second], [second, incoming]), [second]);
  }
});
