import assert from "node:assert/strict";
import { test } from "node:test";
import { includeSelected, recordFilter, withFilter } from "./list-position.ts";

test("restore a chosen record beyond the first page, even with identical names", () => {
  const page = [{ id: "a", filename: "同じ.step" }, { id: "b", filename: "同じ.step" }];
  const saved = { id: "c", filename: page[0].filename };
  assert.deepEqual(includeSelected(page, "c", saved), [saved, ...page]);
  assert.equal(includeSelected(page, "a", saved), page);
  assert.equal(includeSelected(page, "b", page[1]), page);
  assert.equal(includeSelected(page, "c", null), page);
  assert.equal(includeSelected(null, "c", saved), null);
  assert.equal(includeSelected(page, null, saved), page);
  assert.equal(page.length, 2);
});

test("restore only a known filter, retain the other search options and never store record data", () => {
  const query = "show=stale&units=in";
  assert.equal(recordFilter(query), "stale");
  assert.equal(recordFilter("show=unsupported"), "all");
  assert.equal(recordFilter("show=toString"), "all");
  assert.equal(recordFilter(""), "all");
  assert.equal(withFilter("/records/c", query, "decided"), "/records/c?show=decided&units=in");
  assert.equal(withFilter("/records/b", query, "all"), "/records/b?units=in");
  assert.equal(withFilter("/records", "", "all"), "/records");
});
