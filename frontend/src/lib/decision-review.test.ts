import assert from "node:assert/strict";
import test from "node:test";
import { dispositionRequest, reviewStamp, supplierTermsSeen } from "./decision-review.ts";

const displayed = {
  disposition_updated_at: "2026-01-02T10:00:00.000001+00:00",
  approved_at: "2026-01-02T10:00:00.000009+00:00",
};

test("approval and disposition timestamps survive a round trip to the microsecond", () => {
  const other = { ...displayed, approval_note: "private" };
  assert.deepEqual(reviewStamp(other), displayed);
  assert.deepEqual(reviewStamp(null), { disposition_updated_at: null, approved_at: null });
  assert.deepEqual(reviewStamp({ approved_at: displayed.approved_at }), { ...displayed, disposition_updated_at: null });
});

test("every explicit supplier decision echoes the amount and source shown, including a known empty price", () => {
  for (const price of [null, { usd_each: 0.004, source: "you" }, { usd_each: 0.0049, source: "parts_list" }] as const) {
    const terms = supplierTermsSeen(price);
    const body = dispositionRequest(displayed, { disposition: "supplier", quantity: 50, note: "  Keep  ", expected_supplier: terms });
    assert.deepEqual(body, { disposition: "supplier", note: "Keep", quantity: 50,
      expected_supplier: price ?? { usd_each: null, source: null }, expected_review: displayed });
  }
  assert.throws(() => dispositionRequest(displayed, { disposition: "supplier", quantity: 50 }), /review/i);
  for (const invalid of [NaN, Infinity, -1, 0]) {
    assert.throws(() => supplierTermsSeen({ usd_each: invalid, source: "you" }));
  }
  assert.throws(() => supplierTermsSeen({ usd_each: 0.004, source: null }));
  assert.throws(() => supplierTermsSeen({ usd_each: null, source: "parts_list" }));
});

test("changing notes, withdrawing and choosing other routes never forward supplier terms", () => {
  const extra = { note: "  Hold ", expected_supplier: supplierTermsSeen(null) };
  for (const disposition of ["supplier", "outside", null] as const) {
    assert.deepEqual(dispositionRequest(displayed, { ...extra, disposition }), {
      disposition, note: disposition ? "Hold" : null, expected_review: displayed,
    });
  }
  const route = { disposition: "inhouse", quantity: 50, process: "cnc_3axis", material: "Aluminum" } as const;
  assert.deepEqual(dispositionRequest(displayed, { ...extra, ...route }), {
    ...route, note: "Hold", expected_review: displayed,
  });
});
