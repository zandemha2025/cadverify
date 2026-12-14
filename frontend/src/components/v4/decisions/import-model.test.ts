import assert from "node:assert/strict";
import { test } from "node:test";
import {
  blank, hasImportChanges, isPracticeColumn, labels, pageCount, practiceContent, preview, readContents,
  resultUnknown, type Source,
} from "./import-model.ts";

const draft = {
  ...blank(),
  cursor: "00091",
  as_of: "2026-02-27T00:30:10+03:00",
  expected_rows: "1",
  sites: "0001",
  content: "part_id\r\n000014\r\n",
  complete: true,
  training: true,
};

test("every source starts empty and clearing removes all supplied controls and practice status", () => {
  for (const source of Object.keys(labels) as Source[]) {
    const fresh = blank(source);
    assert.equal(fresh.source, source);
    for (const value of [fresh.content, fresh.fileName, fresh.cursor, fresh.as_of, fresh.expected_rows, fresh.sites]) {
      assert.equal(value, "");
    }
    assert.equal(fresh.training, false);
    assert.equal(fresh.complete, false);
    assert.equal(hasImportChanges(fresh), false);
    for (const change of [{ content: "data" }, { complete: true }, { training: true }, { sites: "東京" }]) {
      assert.equal(hasImportChanges({ ...fresh, ...change }), true);
    }
  }
});

test("export controls keep IDs, original offsets and decimal strings without UI-only metadata", () => {
  const body = preview({
    ...draft,
    quantities: "stock/EA=0\norder/EA=50",
    currencies: "SAR=000.10\nUSD=16.00",
    mapping: "SKU=part_id",
  });
  assert.deepEqual(body, {
    source: "sap",
    format: "csv",
    schema_version: 1,
    cursor: "00091",
    as_of: "2026-02-27T00:30:10+03:00",
    expected_rows: 1,
    allowed_sites: ["0001"],
    content: "part_id\r\n000014\r\n",
    complete: true,
    training: true,
    quantity_totals: { "stock/EA": "0", "order/EA": "50" },
    currency_totals: { SAR: "000.10", USD: "16.00" },
    mapping: { SKU: "part_id" },
    mapping_version: "v1",
    freshness_hours: 168,
    catalog_revision: null,
  });
});
test("a practice edit stays fictional and a cleared ordinary draft omits the practice flag", () => {
  const corrected = { ...draft, cursor: "corrected", content: "part_id\n000018" };
  assert.equal(preview(corrected).training, true);
  const normal = { ...corrected, training: false };
  assert.ok(!("training" in preview(normal)));
  assert.equal(preview({ ...normal, content: "part_id,ScaleCAD practice only\n000012,Yes" }).training, true);
});
test("reformatted worksheet headers keep their practice warning across export formats", () => {
  for (const marker of ["SCALECAD PRACTICE ONLY", "ScaleCAD_practice-only", '" Scalecad   Practice Only "']) {
    for (const separator of [",", "\t", ";"]) {
      const rows = `SKU${separator}${marker}\r\n000017${separator}Yes`;
      assert.equal(practiceContent(rows, 1), true);
      assert.equal(practiceContent("Export\r\n" + rows, 2), true);
    }
  }
  assert.equal(practiceContent("SKU,Notes\n000017,SCALECAD_PRACTICE_ONLY", 1), false);
  assert.equal(practiceContent("SKU,ScaleCAD practice only notes\n000017,Yes", 1), false);
  assert.equal(practiceContent('SKU,"Notes, ScaleCAD practice only"\n000017,Yes', 1), false);
  assert.equal(practiceContent("SKU\tScaleCAD\tPractice\tOnly\n000017\t1\t2\t3", 1), false);
  assert.equal(isPracticeColumn("ScaleCAD_Practice-Only"), true);
});
test("ambiguous controls and local timestamps are never sent", () => {
  for (const override of [
    { currencies: "USD=1\n USD = 2" },
    { quantities: "qty=1=2" },
    { mapping: "missing" },
    { sites: "0001\n0001" },
    { as_of: "2026-01-02T06:40" },
    { as_of: "nonsenseTZ" },
    { content: "bad\0record" },
  ]) {
    assert.throws(() => preview({ ...draft, ...override }));
  }
});
test("file hashing retains UTF-8 preamble, CRLF and trailing line", async () => {
  const data = "\ufeff" + draft.content;
  assert.equal(await readContents(new Blob([data])), data);
  await assert.rejects(readContents(new Blob([new Uint8Array([0xc0, 0x80])])), /UTF-8/);
  await assert.rejects(readContents(new Blob([])), /nonempty/);
  await assert.rejects(readContents(new Blob([new Uint8Array(8_000_001)])), /8 MB/);
});
test("row counts separate within-file duplicates from replays without double counting", () => {
  const stats = { received: 30, accepted: 2, duplicates: 10, rejected: 6, unchanged: 22 };
  assert.deepEqual(
    ["", "accepted", "unchanged", "rejected", "duplicate"].map((s) => pageCount(stats, s)),
    [30, 2, 12, 6, 10],
  );
});

test("a missing outcome requires read-back while a denied action stays denied", () => {
  for (const status of [0, 408, 502, 503, 504]) assert.equal(resultUnknown(status), true);
  for (const status of [undefined, 200, 401, 403, 409, 422, 429]) assert.equal(resultUnknown(status), false);
});
