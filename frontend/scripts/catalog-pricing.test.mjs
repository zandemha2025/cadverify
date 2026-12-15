import assert from "node:assert/strict";
import { test } from "node:test";
import { assertCatalogOrder, catalogAccuracy, catalogFixture } from "./catalog-pricing.mjs";

const metal = { id: "01ORIGINAL", hash: "a".repeat(64) };
const signedId = "01RECHECKED";
const at = "2026-12-15T18:52:00.123456Z";
const record = {
  id: signedId, mesh_hash: metal.hash, user_disposition: "supplier",
  disposition_basis: { supplier: true, quantity: 100, usd_each: 6.2, price_source: "you",
    lot: { price_usd: 12.4, per: 2 }, order_usd: "620.00" },
  approval_status: "approved", approved_at: at, signoff: { by: "Buyer", at, stale: false },
};

test("the catalog review link identifies the signed recheck even when both records have the same mesh", () => {
  const board = catalogFixture(metal, signedId);
  const row = board.rows.find(r => r.outcome === "supplier");
  assert.equal(row.part_key, metal.hash);
  assert.equal(row.cost_decision_id, signedId);
  assert(row.signoff.stale);
  const regular = catalogFixture(metal, signedId, false);
  assert.equal(regular.machines[0].name, "Mill 3");
  assert.notEqual(regular.machines[0].name, board.machines[0].name);
  assert.deepEqual(regular.answer, board.answer);
  assert.throws(() => catalogFixture(metal, metal.id));
  assert.throws(() => catalogFixture(metal));
});

test("the saved order must have the same current approval, amount, source and quantity", () => {
  const check = patch => assertCatalogOrder({ ...record, ...patch }, metal.hash, signedId);
  check({});
  for (const patch of [
    { id: metal.id }, { mesh_hash: "b".repeat(64) }, { user_disposition: "outside" },
    { approval_status: "unreviewed" }, { signoff: null }, { signoff: { ...record.signoff, stale: true } },
    { signoff: { ...record.signoff, at: "2026-12-15T18:52:00.123457Z" } }, { supplier_basis_changed: true },
  ]) assert.throws(() => check(patch));
  for (const change of [{ quantity: 1000 }, { usd_each: 12.4 }, { price_source: "parts_list" },
    { lot: { price_usd: 6.2, per: 2 } }, { order_usd: "6200.00" }]) {
    assert.throws(() => check({ disposition_basis: { ...record.disposition_basis, ...change } }));
  }
});

test("only an empty comparison for this part can stand in for the synthetic run", () => {
  const empty = { scope: { part: metal.hash, run: null }, rows: [], summary: { parts: 0, actuals: 0 } };
  const run = catalogAccuracy(empty, metal.hash, "01BATCH");
  assert.deepEqual(run.scope, { part: null, run: "01BATCH" });
  assert.equal(empty.scope.part, metal.hash);
  for (const patch of [{ scope: { part: null, run: null } }, { rows: [{}] }, { summary: { parts: 1, actuals: 1 } }]) {
    assert.throws(() => catalogAccuracy({ ...empty, ...patch }, metal.hash, "01BATCH"));
  }
});
