import assert from "node:assert/strict";
import { test } from "node:test";
import type { CostDecisionGovernance, CostEstimate } from "@/lib/api";
import type { RouteOption } from "./facts.ts";
import { supplierOrder, comparisonEstimate } from "./supplier-order.ts";

const order = {
  user_disposition: "supplier", approval_status: "approved",
  disposition_basis: { supplier: true, quantity: 100, usd_each: 6.2, price_source: "you" },
} as CostDecisionGovernance;

test("approval keeps the saved supplier terms distinct from a machine estimate at another quantity", () => {
  const route = {
    mine: true, process: "cnc_3axis", material: "6061-T6",
    est: { unit_cost_usd: 37.9956, quantity: 100 } as CostEstimate,
  } as RouteOption;
  assert.deepEqual(supplierOrder(order), {
    k: "Approved supplier price", v: "$6.20 each", s: "entered manually · 100 parts",
  });
  assert.deepEqual(comparisonEstimate(route, 100), {
    k: "In-house estimate at 100", v: "$37.9956 each", s: "3-axis milling · 6061-T6",
  });
  assert.equal(comparisonEstimate(route, 500), null);
  assert.equal(supplierOrder({ ...order, user_disposition: "inhouse" }), null);
  assert.equal(supplierOrder({ approval_status: "approved", disposition_note: "Review only" }), null);
});

test("the approved lot and its order total are still visible after a recheck", () => {
  const basis = { ...order.disposition_basis!, usd_each: 1.0000001, quantity: 10_000_000,
    lot: { price_usd: 1000.0001, per: 1000 }, order_usd: "10000001.00" };
  const expected = { k: "Approved supplier price", v: "$1.0000001 each",
    s: "entered manually · 10,000,000 parts · $1,000.0001 per 1,000 · $10,000,001.00 total" };
  assert.deepEqual(supplierOrder({ ...order, disposition_basis: basis }), expected);
  const previous = supplierOrder({ ...order, disposition_basis: basis, supplier_basis_changed: true });
  assert.deepEqual(previous, { ...expected, k: "Previous supplier price" });
  const third = { ...order.disposition_basis!, usd_each: 1 / 3, quantity: 3, lot: { price_usd: 1, per: 3 }, order_usd: "1.00" };
  assert.deepEqual(supplierOrder({ ...order, disposition_basis: third }), {
    k: "Approved supplier price", v: "about $0.333333 each", s: "entered manually · 3 parts · $1.00 per 3 · $1.00 total",
  });
});

test("a job shop comparison uses that offer, never the supplier price", () => {
  const shop = { jobShop: { price: { unit_cost_usd: 12.345678 } }, process: "cnc_3axis", material: "6061" } as RouteOption;
  assert.equal(comparisonEstimate(shop, 1)?.v, "$12.345678 each");
  assert.equal(comparisonEstimate({ ...shop, jobShop: { price: null } }, 1), null);
});

test("an unsigned or reopened outcome stays recorded and a stale approval is historical", () => {
  assert.equal(supplierOrder({ ...order, approval_status: "unreviewed", disposition_note: "確認" })?.k, "Recorded supplier price");
  for (const change of [{ supplier_basis_changed: true }, { is_stale: true }, { rates: { out_of_date: true } }]) {
    const figure = supplierOrder({ ...order, ...change } as CostDecisionGovernance);
    assert.equal(figure?.k, "Previous supplier price");
    assert.equal(figure?.v, "$6.20 each");
  }
});

test("fractional cents, one part, and six-figure orders retain their saved source and quantity", () => {
  const list = { ...order.disposition_basis!, price_source: "parts_list" as const, quantity: 1, usd_each: 0.000125 };
  assert.deepEqual(supplierOrder({ ...order, disposition_basis: list }), {
    k: "Approved supplier price", v: "$0.000125 each", s: "parts list · 1 part",
  });
  assert.equal(supplierOrder({ ...order, disposition_basis: { ...list, quantity: 120000 } })?.s, "parts list · 120,000 parts");
});

test("an approved supplier choice with no amount never approves a price", () => {
  const blank = { ...order.disposition_basis!, usd_each: null, price_source: null };
  assert.deepEqual(supplierOrder({ ...order, disposition_basis: blank }), {
    k: "Approved supplier choice", v: "No price entered", s: "100 parts",
  });
  for (const disposition_basis of [null, { ...blank, usd_each: 6.2 }, { ...blank, quantity: 0 },
    ...[0, -5, Infinity, NaN].map(usd_each => ({ ...blank, usd_each }))]) {
    const figure = supplierOrder({ ...order, disposition_basis });
    assert.doesNotMatch(figure!.k, /Approved supplier price/);
    assert.doesNotMatch(figure!.v, /NaN|Infinity|\$0\.00/);
  }
});
