import assert from "node:assert/strict";
import { test } from "node:test";
import { practiceContent, readContents } from "./import-model.ts";
import { isPracticeWorksheet, separator, templates, type Sheet } from "./import-worksheet-model.ts";

for (const [kind, fields] of [
  ["stock", ["Part number", "Site", "On hand", "Reserved", "Demand", "Unit"]],
  ["pairs", ["Style", "Site", "Size", "Good pairs", "Yield %", "Unit"]],
] as const) {
  test(kind + " template has one CSV header and no data or practice flag", async () => {
    const csv = await readContents(new Blob([templates[kind]], { type: "text/csv" }));
    assert.equal(separator(csv), "comma");
    assert.deepEqual(csv.split("\r\n"), [fields.join(","), ""]);
    assert.equal(practiceContent(csv), false);
  });
}

test("review and corrections keep either practice signal without rewriting the saved policy", () => {
  const record: Sheet = {
    id: "earlier",
    actor: 1,
    created_at: "2026-02-28T12:00:00Z",
    next_id: null,
    evidence_sha256: "a".repeat(64),
    evidence: {
      version: 1,
      file_sha256: "b".repeat(64),
      policy: {
        kind: "stock", delimiter: "comma", header: 1, numbers: "plain", sample: false, mapping: {},
        label: "Earlier worksheet", as_of: "2026-02-28", previous: null, previous_sha256: null,
        single_site: null, reservations_excluded: false, unit_confirmed: false, capacity: null,
        assumed_yield: null,
      },
      ignored: ["ScaleCAD_Practice-Only"],
      blank_rows: 0,
      summary: null,
      rows: [],
    },
  };
  assert.equal(isPracticeWorksheet(null), false);
  assert.equal(isPracticeWorksheet({ ...record, training: true }), true);
  assert.equal(record.evidence.policy.sample, false);
  const ordinary = { ...record, evidence: { ...record.evidence, ignored: [] } };
  assert.equal(isPracticeWorksheet(ordinary), false);
  const marked = { ...record, evidence: { ...record.evidence, policy: { ...record.evidence.policy, sample: true } } };
  assert.equal(isPracticeWorksheet(marked), true);
  assert.equal(isPracticeWorksheet({ ...marked, training: false }), true);
});
