import test from "node:test";
import assert from "node:assert/strict";
import { annualAmount, annualPrice, annualTotal, units } from "./annual-spend.ts";

test("an unpriced order is not free and partial totals name their coverage", () => {
  assert.equal(annualTotal({ units: 1, priced_units: 0, usd: "0.00" }), "1 unit · Price unknown");
  assert.equal(annualTotal({ units: 3, priced_units: 1, usd: "1.01" }), "3 units · USD 1.01 for 1 priced unit");
  assert.equal(annualTotal({ units: 14, priced_units: 14, usd: "2.02" }), "14 units · USD 2.02");
  assert.equal(annualTotal({ units: 0, priced_units: 0, usd: "0.00" }), "0 units");
  assert.equal(annualAmount("0.00"), "USD 0.00 after rounding");
  assert.equal(annualAmount(null), "Price unknown");
});

test("assembly quantities and spend remain exact through display", () => {
  const count = "4611686014132420609";
  assert.equal(annualTotal({ units: count, priced_units: count, usd: "662106349171868958.86" }),
    "4611686014132420609 units · USD 662106349171868958.86");
  assert.equal(units(count, "priced"), "4611686014132420609 priced units");
  assert.equal(units(1, "original"), "1 original unit");
  assert.equal(units(null), "Unknown units");
});

test("an annual line shows the lot used for the calculation or the saved unit", () => {
  assert.equal(annualPrice({ usd: "1.01", usd_each: 1.005 / 7, price_lot: { price_usd: 1.005, per: 7 } }), "$1.005 per 7");
  assert.equal(annualPrice({ usd: "1.00", usd_each: .143571 }), "$0.143571 each");
  assert.equal(annualPrice({ usd: "0.00", usd_each: .000001 }), "$0.000001 each");
  assert.equal(annualPrice({ usd: null, usd_each: .000001 }), null);
  assert.equal(annualPrice({ usd: null, usd_each: null }), null);
});
