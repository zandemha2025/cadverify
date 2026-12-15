import assert from "node:assert/strict";
import { test } from "node:test";
import { governanceLabel, riskLabel, selectionWarning } from "./approval-status.ts";

const approved = { approval_status: "approved", is_stale: false };
const changedSupplier = { ...approved, user_disposition: "supplier", supplier_basis_changed: true };
const changedRates = { ...approved, rates: { out_of_date: true } };
const stale = { ...approved, is_stale: true };

test("Classic preserves a calibration hold ahead of a prior signature or changed price", () => {
  for (const row of [approved, changedSupplier, changedRates, stale]) {
    const held = { ...row, stale_reason: "unverified_calibration" };
    assert.deepEqual(governanceLabel(held), { label: "Quarantined", tone: "warn" });
    assert.equal(riskLabel(held), "quarantined");
    assert.match(selectionWarning([held]), /^This will be an internal draft/);
  }
});

test("Classic history warns before considering an old approval", () => {
  for (const row of [changedSupplier, changedRates, stale, { ...stale, approval_status: "unreviewed" }]) {
    assert.deepEqual(governanceLabel(row), { label: "Stale", tone: "warn" });
  }
  assert.deepEqual(governanceLabel(approved), { label: "Approved", tone: "pass" });
  assert.deepEqual(governanceLabel({}), { label: "Unreviewed", tone: "neutral" });
});

test("Classic RFQ warnings keep stale, unapproved and approved records distinct", () => {
  for (const row of [changedSupplier, changedRates, stale, { ...stale, approval_status: "unreviewed" }]) {
    assert.equal(riskLabel(row), "stale");
  }
  assert.equal(riskLabel({}), "unapproved");
  assert.equal(riskLabel(approved), null);
});

test("a rates-only warning never masks an RFQ draft hold", () => {
  assert.equal(selectionWarning([]), null);
  assert.equal(selectionWarning([approved]), null);
  assert.match(selectionWarning([changedRates]), /^Rates changed/);
  for (const held of [changedSupplier, stale, { approval_status: "unreviewed" }]) {
    assert.match(selectionWarning([changedRates, held]), /^This will be an internal draft/);
    assert.match(selectionWarning([held, approved]), /^This will be an internal draft/);
  }
});
