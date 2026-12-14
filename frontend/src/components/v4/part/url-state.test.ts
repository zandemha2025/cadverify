import test from "node:test";
import assert from "node:assert/strict";
import { readPartPrice } from "./checked-record.ts";
import { openingRecord, partSearch } from "./url-state.ts";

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
