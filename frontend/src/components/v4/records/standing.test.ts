import { test } from "node:test";
import assert from "node:assert/strict";
import type { CostDecisionGovernance } from "@/lib/api";
import { afterSupplierPrice, currentlyApproved } from "./standing.ts";

const signed: CostDecisionGovernance & { mesh_hash: string } = {
  mesh_hash: "bracket",
  user_disposition: "supplier",
  approval_status: "approved",
  is_stale: false,
  signoff: { by: "Reviewer", by_user_id: 8, at: "2026-04-01", note: null, stale: false, stale_reason: null, stale_at: null },
  disposition_basis: { process: "", material: "", supplier: true, quantity: 50, usd_each: 0.004, price_source: "you" },
};

test("a saved price edit updates this part's approvals without rewriting the signed price", () => {
  for (const price of [null, { usd_each: 0.0049, source: "you" }, { usd_each: 0.004, source: "parts_list" }] as const) {
    const changed = afterSupplierPrice(signed, "bracket", price);
    assert.equal(currentlyApproved(changed), false);
    assert.equal(changed.approval_status, "approved");
    assert.equal(changed.disposition_basis, signed.disposition_basis);
    assert.equal(changed.is_stale, false);
    assert.deepEqual(changed.signoff, { ...signed.signoff, stale: true, stale_reason: "supplier_basis_changed" });
    assert.equal(currentlyApproved(signed), true);
    const restored = afterSupplierPrice(changed, "bracket", { usd_each: 0.004, source: "you" });
    assert.equal(currentlyApproved(restored), true);
    assert.deepEqual(restored.signoff, signed.signoff);
  }
});

test("buy price changes leave other parts, in-house choices and prior engineering holds alone", () => {
  assert.equal(afterSupplierPrice(signed, "housing", null), signed);
  const other = { ...signed, user_disposition: "inhouse" as const };
  assert.equal(afterSupplierPrice(other, "bracket", null), other);
  const held = { ...signed, is_stale: true, stale_reason: "part_specs_changed",
    signoff: { ...signed.signoff!, stale: true, stale_reason: "part_specs_changed", stale_at: "2026-04-04" } };
  const updated = afterSupplierPrice(held, "bracket", null);
  assert.equal(updated.supplier_basis_changed, true);
  assert.equal(updated.signoff, held.signoff);
  assert.equal(currentlyApproved(afterSupplierPrice(updated, "bracket", { usd_each: 0.004, source: "you" })), false);
});

test("stale rates keep a restored supplier price in review without erasing an engineering hold", () => {
  const old = { ...signed, rates: { out_of_date: true },
    signoff: { ...signed.signoff!, stale: true, stale_reason: "rates_changed", stale_at: "2026-04-04" } };
  assert.equal(currentlyApproved(old), false);
  const changed = afterSupplierPrice(old, "bracket", null);
  assert.equal(changed.signoff, old.signoff);
  const restored = afterSupplierPrice(changed, "bracket", { usd_each: 0.004, source: "you" });
  assert.equal(currentlyApproved(restored), false);
  assert.equal(restored.signoff, old.signoff);
});
