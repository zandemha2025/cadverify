import test from "node:test";
import assert from "node:assert/strict";
import { readPartPrice } from "./checked-record.ts";
import { openingRecord, openingView, partSearch, partViewHref } from "./url-state.ts";

test("a browser return opens the repriced order even when another record is newest", async () => {
  const search = partSearch("?record=ORDER25", { lens: "cost", q: 25, qs: [1, 25, 100] });
  const requested = openingRecord(new URLSearchParams(search));
  assert.equal(requested, "ORDER25");
  const price = await readPartPrice("part", requested, [{ id: "NEWER" }], async id => ({ id, mesh_hash: "part" }));
  assert.equal(price.latest?.id, "ORDER25");
  assert.equal(openingRecord(new URLSearchParams("?lens=cost")), null);
});

test("blank or repeated record parameters cannot open the latest price", async () => {
  for (const query of ["record", "record=", "record=A&record=B", "record=A&record=A", "record=&record=A"]) {
    const requested = openingRecord(new URLSearchParams(query));
    assert.equal(requested, "");
    const price = await readPartPrice("part", requested, [{ id: "NEWER" }], async () => assert.fail("unexpected read"));
    assert.equal(price.latest, null);
    assert.ok(price.latestError);
  }
});

test("the lens and the priced quantity go in the URL, and nothing else changes", () => {
  assert.equal(partSearch("", { lens: "make", q: 10, qs: [1, 10, 100] }), "?lens=make&qty=10");
  assert.equal(partSearch("?problem=open&method=fdm", { lens: "cost", q: 1000, qs: [10, 1000] }), "?problem=open&method=fdm&lens=cost&qty=1000");
  assert.equal(partSearch("?lens=cost&qty=10", { lens: "decide", q: 100, qs: [10, 100] }), "?lens=decide&qty=100");
});

test("a quantity the record didn't price isn't written (it would read as a request on reopen)", () => {
  assert.equal(partSearch("?qty=250", { lens: "cost", q: 250, qs: [10, 100] }), "?lens=cost");
  assert.equal(partSearch("", { lens: "make", q: 10, qs: [] }), "?lens=make", "an analysis-only part keeps its lens");
});

test("the price behind an answer opens its own record, order size and grade", () => {
  const grade = { process: "cnc_3axis", material: "6061 + T6/α" };
  const url = new URL(partViewHref("a/b", "ORDER+1", "cost", 10_000, grade), "https://example.test");
  assert.equal(url.pathname, "/app/part/a%2Fb");
  assert.equal(openingRecord(url.searchParams), "ORDER+1");
  assert.deepEqual(openingView(url.searchParams), { lens: "cost", qty: 10_000, grade });
  const specs = new URL(partViewHref("a/b", "ORDER+1", "use", 10_000, grade), url);
  assert.equal(openingRecord(specs.searchParams), "ORDER+1");
  assert.deepEqual(openingView(specs.searchParams), { lens: "use", qty: 10_000, grade });
  assert.equal(partViewHref("part", null, "use", null, null), "/app/part/part?lens=use");
});

test("a new record or an explicit reset can clear the previous price selection", () => {
  const search = "?record=ORDER25&qty=25&proc=mjf&material=PA12&method=fdm";
  const changed = partSearch(search, { lens: "cost", q: 100, qs: [25, 100], grade: null });
  assert.equal(changed, "?record=ORDER25&qty=100&method=fdm&lens=cost");
  assert.deepEqual(openingView(new URLSearchParams(changed)), { lens: "cost", qty: 100, grade: null });
  const grade = { process: "fdm", material: "ABS" };
  const picked = partSearch(changed, { lens: "cost", q: 100, qs: [25, 100], grade });
  assert.deepEqual(openingView(new URLSearchParams(picked)), { lens: "cost", qty: 100, grade });
});

test("links without a complete grade still open their requested view", () => {
  const open = (search: string) => openingView(new URLSearchParams(search));
  assert.deepEqual(open("?qty=25&proc=mjf"), { lens: "cost", qty: 25, grade: null });
  assert.deepEqual(open("?lens=shop&qty=25"), { lens: "shop", qty: 25, grade: null });
  assert.deepEqual(open("?lens=bogus&qty=-3"), { lens: "make", qty: null, grade: null });
});

test("Decide opens the saved record and only requests a positive whole order", () => {
  for (const qty of [50, 125_000, null, -1, 0, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    const url = new URL(partViewHref("件/ب", "r/&?=", "decide", qty, null), "https://example.test");
    assert.equal(url.pathname, "/app/part/%E4%BB%B6%2F%D8%A8");
    assert.equal(openingRecord(url.searchParams), "r/&?=");
    assert.equal(url.searchParams.has("qty"), qty === 50 || qty === 125_000);
    assert.deepEqual(openingView(url.searchParams), { lens: "decide", qty: qty === 50 || qty === 125_000 ? qty : null, grade: null });
  }
});
