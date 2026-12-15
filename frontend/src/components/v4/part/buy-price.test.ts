import { resolvedAnnualVolume } from "../../../lib/verify/program-rollup.ts";
import { browserWorkspace } from "../../../lib/workspace-binding.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { buyCompareText, buyPriceText, purchaseBasis, isTie, keepBuyingWhy, makeOrBuy, readTypedPrice, saveBuyPrice } from "./buy-price.ts";

test("annual savings need the price at the annual volume and round once per order", () => {
  const price = { usd_each: 150, source: "you" as const };
  const one = buyCompareText(price, { usd: 100, machine: "Mill", quantity: 1 }, 100)!;
  assert.match(one, /saves \$50\.00 each/);
  assert.doesNotMatch(one, /year/);
  const recurring = { usd_each: 1.005 / 7, price_usd: 1.005, per: 7, source: "you" as const };
  assert.match(buyCompareText(recurring, { usd: 0.01, machine: "Mill", quantity: 7 }, 7)!, /\$0\.94 a year/);
  const older = { ...recurring, usd_each: 0.143571 };
  assert.equal(buyPriceText(older), "$0.143571 each · you entered it");
  assert.match(buyCompareText(older, { usd: 0.01, machine: "Mill", quantity: 7 }, 7)!, /\$0\.93 a year/);
  const yearly = buyCompareText(price, { usd: 70, machine: "Mill", quantity: 100 }, 100)!;
  assert.match(yearly, /\$8,000\.00 a year/);

  for (const [usd, paid, qty, total] of [
    [0.01, 0.025, 3, "$0.05"],
    [0.01, 1 / 3, 3000000, "$970,000.00"],
    [0.01, 1.0000001, 10000000, "$9,900,001.00"],
    [0.004, 0.025, 100000, "$2,100.00"],
    [1.001, 1.115, 500, "$57.00"],
    [2.500001, 12.765432, 10001, "$102,664.58"],
    [0.01, 10000000, 10000000, "$99,999,999,900,000.00"],
  ] as const) {
    const text = buyCompareText({ usd_each: paid, source: "you" }, { usd, machine: "Mill", quantity: qty }, qty)!;
    assert.ok(text.includes(`${total} a year`), text);
  }
});

test("editing a saved price starts from its declared lot and never a rounded label", () => {
  const lot = { price_usd: 1.005, per: 7, usd_each: 1.005 / 7, source: "parts_list" as const };
  const { price, per } = purchaseBasis(lot);
  assert.deepEqual(readTypedPrice(String(price), String(per)), { price_usd: 1.005, per: 7 });
  assert.deepEqual(purchaseBasis({ ...lot, usd_each: 0.143571 }), { price: 0.143571, per: 1 });
  assert.deepEqual(purchaseBasis({ usd_each: 0.004, source: "you" }), { price: 0.004, per: 1 });
});

test("what you pay today reads with where it came from (oo-21)", () => {
  assert.equal(buyPriceText({ usd_each: 12.4, source: "you" }), "$12.40 each · you entered it");
  assert.equal(buyPriceText({ usd_each: 12.5, price_usd: 1250, per: 100, source: "parts_list" }), "$1,250.00 per 100 ($12.50 each) · from your parts list");
  assert.equal(buyPriceText(null), null);
});

test("the price per part from a small lot keeps the digits used for approval", () => {
  const lot = { price_usd: 0.0003, per: 200 };
  assert.deepEqual(readTypedPrice("0.0003", "200"), lot);
  for (const source of ["you", "parts_list"] as const) {
    assert.equal(buyPriceText({ ...lot, usd_each: 0.0000015, source }),
      "$0.0003 per 200 ($0.0000015 each) · " + (source === "you" ? "you entered it" : "from your parts list"));
  }
});

test("exact unit quotes retain their digits and repeating prices are marked approximate", () => {
  assert.equal(buyPriceText({ price_usd: 1000.0001, per: 1000, usd_each: 1.0000001, source: "you" }),
    "$1,000.0001 per 1,000 ($1.0000001 each) · you entered it");
  assert.equal(buyPriceText({ price_usd: 1, per: 3, usd_each: 1 / 3, source: "parts_list" }),
    "$1.00 per 3 (about $0.333333 each) · from your parts list");
  assert.match(keepBuyingWhy({ machine: "Mill", usd: 0.34 }, 1 / 3), /about \$0\.333333/);
  assert.match(keepBuyingWhy({ machine: "Mill", usd: 2 }, 1.0000001), /\$1\.0000001 each/);
});

test("a positive supplier price stays visible even at the per-part precision limit", () => {
  assert.equal(buyPriceText({ usd_each: 0.000001, price_usd: 0, per: 1, source: "parts_list" }),
    "$0.000001 each · from your parts list");
  assert.match(String(readTypedPrice("0.0001", "10000000")), /0\.000001 per part/);
  assert.deepEqual(readTypedPrice("0.0001", "100"), { price_usd: 0.0001, per: 100 });
});

test("making against what you pay: the saving a year, or how many times the price", () => {
  const vf2 = { usd: 38.71, machine: "Haas VF-2", quantity: 120 };
  assert.equal(buyCompareText({ usd_each: 5.13, source: "you" }, vf2, 120), "Making it on your Haas VF-2 at $38.71 each costs 7.5× what you pay: buying it is cheaper.");
  assert.equal(buyCompareText({ usd_each: 50, source: "parts_list" }, vf2, 120), "Making it on your Haas VF-2 at $38.71 each saves $11.29 each against what you pay, $1,354.80 a year for 120 parts.");
  assert.equal(buyCompareText({ usd_each: 40, source: "you" }, vf2, null), "Making it on your Haas VF-2 at $38.71 each saves $1.29 each against what you pay.");
  assert.equal(buyCompareText({ usd_each: 30, source: "you" }, vf2, null), "Making it on your Haas VF-2 at $38.71 each costs $8.71 more than what you pay each: buying it is cheaper.");
  assert.equal(buyCompareText(null, vf2, 1), null);
});

test("a price at 100 cannot stand in for the price at 12,000 parts a year", () => {
  const paid = { usd_each: 30, source: "you" } as const;
  const mill = { machine: "Mill", quantity: 100, usd: 20.9661 };
  const demand = resolvedAnnualVolume({ resolved_annual_volume: 12000, annual_volume: 100 });
  assert.equal(buyCompareText(paid, mill, demand),
    "Making it on your Mill at $20.9661 each saves $9.0339 each against what you pay.");
  assert.match(buyCompareText(paid, { ...mill, quantity: 12000, usd: 11.8263 }, demand) ?? "",
    /saves \$18\.1737 each.*\$218,084\.40 a year/);
  const unknown = resolvedAnnualVolume({ resolved_annual_volume: null, annual_volume: 100 });
  assert.doesNotMatch(buyCompareText(paid, mill, unknown) ?? "", /a year/);
});

test("unknown or invalid volumes cannot produce an annual amount", () => {
  const price = { usd_each: 30, source: "parts_list" } as const;
  for (const quantity of [NaN, Infinity, 0, -1, 1.1, Number.MAX_SAFE_INTEGER + 1]) {
    const text = buyCompareText(price, { machine: "Mill", quantity, usd: 11.8263 }, quantity);
    assert.doesNotMatch(text ?? "", /a year|Infinity|NaN|∞/);
  }
  for (const usd of [NaN, Infinity, -1]) {
    assert.equal(buyCompareText(price, { machine: "Mill", quantity: 100, usd }, 100), null);
  }
});

test("annual savings use the original lot and round once to cents", () => {
  for (const [price_usd, per, quantity, expected] of [
    [1.005, 7, 7, "$0.94"], [1.005, 7, 23331, "$3,116.36"],
    [15.675, 700, 700, "$8.68"], [1, 3, 3000000, "$970,000.00"],
  ] as const) {
    const price = { price_usd, per, usd_each: price_usd / per, source: "parts_list" } as const;
    const text = buyCompareText(price, { usd: 0.01, machine: "Mill", quantity }, quantity);
    assert.ok(text?.includes(expected + " a year"), text ?? "Missing purchase comparison");
  }
  const legacy = { price_usd: 1, per: 3, usd_each: 0.333333, source: "you" } as const;
  const old = buyCompareText(legacy, { usd: 0.01, machine: "Mill", quantity: 3000000 }, 3000000);
  assert.match(old ?? "", /\$969,999\.00 a year/);
  assert.equal(buyPriceText(legacy), "$0.333333 each · you entered it");
  assert.equal(buyPriceText({ usd_each: 2, per: 3, source: "you" }), "$2.00 each · you entered it");
});

test("a typed price is read in dollars with an optional per count", () => {
  assert.deepEqual(readTypedPrice("$1,250", "100"), { price_usd: 1250, per: 100 });
  assert.deepEqual(readTypedPrice("12.40", ""), { price_usd: 12.4, per: 1 });
  assert.equal(readTypedPrice("", ""), null);
  assert.match(String(readTypedPrice("abc", "")), /US dollars/);
  assert.match(String(readTypedPrice("3", "1.5")), /how many parts/);
});

test("a comma or pasted foreign amount cannot silently change the supplier price", () => {
  for (const value of ["12,40", "12,400", "$12,40", "1.234,56", "1,2,3", "1 234", "1\u202f234,56",
    "١٢٫٤٠", "１２.４０", "12，40", "1e3", "0x10", "1$2", "1USD2", "USD $10", "0", "10000001", "0.12345"]) {
    const error = readTypedPrice(value, "1");
    assert.equal(typeof error, "string", value);
    assert.match(String(error), /US dollars.*12\.40/, value);
  }
  assert.deepEqual(readTypedPrice("  $1,250.00  ", "100"), { price_usd: 1250, per: 100 });
  assert.deepEqual(readTypedPrice("1,250.00", "100"), { price_usd: 1250, per: 100 });
  assert.deepEqual(readTypedPrice("USD 0.0124", "2"), { price_usd: 0.0124, per: 2 });
  assert.deepEqual(readTypedPrice("10000000 USD", "10000000"), { price_usd: 10000000, per: 10000000 });
  assert.equal(readTypedPrice("  ", "1"), null);
});

test("the per count must be a whole number of parts, without locale substitutions", () => {
  for (const count of ["1,5", "1.5", "1e2", "12 34", "１２", "零", "1\u00a0000", "0", "10000001"]) {
    const error = readTypedPrice("1250", count);
    assert.equal(typeof error, "string", count);
    assert.match(String(error), /how many parts/, count);
  }
});

test("the stored amount and unit price keep sub-cent precision", () => {
  assert.equal(buyPriceText({ usd_each: 0.000124, price_usd: 0.0124, per: 100, source: "you" }),
    "$0.0124 per 100 ($0.000124 each) · you entered it");
});

test("one cent or two percent exactly never creates a saving", () => {
  for (const [usd, paid] of [[0.015, 0.025], [0.035, 0.025], [0.49, 0.5], [0.98, 1], [1.02, 1]]) {
    const make = { usd, machine: "Mill", quantity: 100000 };
    assert.ok(isTie(usd, paid));
    assert.equal(makeOrBuy(make, paid), "buy");
    assert.equal(buyCompareText({ usd_each: paid, source: "you" }, make, 100000), null);
    assert.match(keepBuyingWhy(make, paid), paid < 0.5 ? /within one cent/ : /within 2%/);
  }
  for (const [usd, paid] of [[0.014999, 0.025], [0.035001, 0.025], [0.979999, 1], [1.020001, 1]]) {
    assert.equal(isTie(usd, paid), false);
    assert.equal(makeOrBuy({ usd }, paid), usd < paid ? "make" : "buy");
  }
});

test("a tie shows both prices once, without a competing annual saving or a cheaper-buy claim", () => {
  for (const [usd, paid] of [[32.60, 33.05], [33.50, 33.05], [50, 50], [49, 50], [51, 50], [0.01, 0.02]]) {
    const make = { usd, machine: "Machine A", quantity: 500 };
    assert.equal(makeOrBuy(make, paid), "buy");
    const reason = keepBuyingWhy(make, paid);
    assert.match(reason, /no saving/);
    assert.ok(reason.includes("$" + usd.toFixed(2)));
    assert.ok(reason.includes("$" + paid.toFixed(2)));
    if (paid === 0.02) assert.match(reason, /one cent/);
    assert.equal(buyCompareText({ usd_each: paid, source: "you" }, make, 500), null);
  }
  const price = { usd_each: 50, source: "you" } as const;
  assert.match(buyCompareText(price, { usd: 48.99, machine: "A", quantity: 500 }, 500) ?? "", /saves \$1\.01 each.*\$505\.00 a year/);
  assert.match(buyCompareText(price, { usd: 51.01, machine: "A", quantity: 500 }, 500) ?? "", /buying it is cheaper/);
});

test("make or buy against what you pay follows the run's rule (op-08)", () => {
  // RFS-21039 at 500 a year: make $26.17 against $33.05 paid; at 100 the make price is $33.92.
  assert.equal(makeOrBuy({ usd: 26.17, low: 22.0 }, 33.05), "make");
  assert.equal(makeOrBuy({ usd: 33.92, low: 34.0 }, 33.05), "buy");
  // op-07: a lower price paid today is never made in-house, inside the in-house range or not.
  assert.equal(makeOrBuy({ usd: 33.92, low: 29.0 }, 33.05), "buy");
  // Within 2%: either way, no saving; it stays bought.
  assert.equal(makeOrBuy({ usd: 33.5, low: 29.0 }, 33.05), "buy");
  assert.equal(makeOrBuy({ usd: 32.6 }, 33.05), "buy");
  assert.equal(makeOrBuy({ usd: 32.3 }, 33.05), "make");
  assert.equal(keepBuyingWhy({ usd: 33.5, machine: "Haas VF-2" }, 33.05),
    "Either: no saving. Making it on your Haas VF-2 costs $33.50 each, within 2% of what you pay today ($33.05), so it stays bought.");
  assert.equal(makeOrBuy(null, 33.05), null);
  assert.equal(makeOrBuy({ usd: 10 }, null), null);
  assert.equal(keepBuyingWhy({ usd: 33.92, low: 34.0, high: 40.1, machine: "Haas VF-2" }, 33.05),
    "What you pay today, $33.05 each, is below making it on your Haas VF-2 ($33.92 each, $34.00–$40.10).");
});

test("saving a supplier price requires the account and workspace shown on this tab", async (t) => {
  const price = { price_usd: 31, per: 2 };
  const save = t.mock.method(globalThis, "fetch", async () => Response.json({ buy_price: price }));
  await assert.rejects(saveBuyPrice("part", price), /wasn’t saved/);
  assert.equal(save.mock.callCount(), 0);
  browserWorkspace.bind(7, "workshop");
  assert.deepEqual(await saveBuyPrice("part", price), price);
  assert.equal(save.mock.callCount(), 1);
  const [url, init] = save.mock.calls[0].arguments;
  assert.equal(url, "/api/proxy/part-context/part");
  const headers = new Headers(init?.headers);
  assert.equal(headers.get("X-ScaleCAD-Account-ID"), "7");
  assert.equal(headers.get("X-ScaleCAD-Workspace-ID"), "workshop");
  assert.equal(headers.get("content-type"), "application/json");
  assert.deepEqual(JSON.parse(String(init?.body)), { buy_price: price });
});
