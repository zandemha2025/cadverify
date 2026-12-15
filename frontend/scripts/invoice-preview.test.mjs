import assert from "node:assert/strict";
import { test } from "node:test";
import { checkInvoiceLabel, checkInvoiceRows } from "./invoice-preview.mjs";

test("each invoice preview must match the checked part, payment type, quantity and unit price", () => {
  const hash = "a".repeat(64);
  const rows = [0.00004, 1299.9945, 1 / 3].map((cost_each, i) => ({
    status: "matched", part: { key: hash },
    values: { quantity: i === 2 ? 3 : 1, source_type: "invoice", cost_each },
  }));
  checkInvoiceRows(rows, hash);
  for (const change of [
    r => { r[0].values.cost_each = 0; },
    r => { r[1].values.cost_each = 1300; },
    r => { r[2].values.cost_each = 1; },
    r => { r[2].values.quantity = 1; },
    r => { r[0].values.source_type = "actual"; },
    r => { r[1].part.key = "b".repeat(64); },
    r => { r[0].status = "unmatched"; },
    r => r.pop(),
  ]) {
    const wrong = structuredClone(rows);
    change(wrong);
    assert.throws(() => checkInvoiceRows(wrong, hash), assert.AssertionError);
  }
});

test("invoice row labels must stay on one line beside the correct part", () => {
  const label = { text: "Row 5001", lines: 1, gap: 12 };
  checkInvoiceLabel(label, 5001);
  for (const invalid of [{ lines: 4 }, { gap: -1 }, { lines: 0 }, { text: "Row 4" }]) {
    assert.throws(() => checkInvoiceLabel({ ...label, ...invalid }, 5001), assert.AssertionError);
  }
});
