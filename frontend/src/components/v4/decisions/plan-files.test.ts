import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Usage } from "./domain.ts";
import { applyEdits, editableConfirmations, type Saved, type Simulation } from "./simulation.ts";
import { anchor, detachWorksheets, matchReference, readReturn, template, worksheetChoices } from "./plan-files.ts";

test("an older worksheet can be detached in the same draft as its missing confirmations", () => {
  const saved = {
    spares: { movements: [{ id: "A", quantity: 20 }], plants: [{ name: "B", status: "active" }] },
    portfolio: { jobs: [{ id: "J" }] },
    sheets: {
      movements: { csv: "id,quantity\r\nA,20\r\n" },
      plants: { csv: "name,status\r\nB,active\r\n" },
      usages: { csv: "\ufeffpart\r\n測試\r\n", file_sha256: "a".repeat(64) },
    },
  };
  const original = structuredClone(saved);
  const draft = editableConfirmations(saved);
  assert.deepEqual(worksheetChoices(saved, false).sort(), ["movements", "plants", "usages"]);
  assert.equal(detachWorksheets(draft, []), draft);
  const changed = applyEdits(detachWorksheets(draft, ["movements", "plants"]), [
    [["portfolio", "jobs", 0, "qualified"], false],
    [["spares", "movements", 0, "confirmed"], false],
    [["spares", "plants", 0, "status"], "unknown"],
  ]);
  assert.deepEqual(changed.sheets, { usages: original.sheets.usages });
  assert.deepEqual(changed.portfolio, { jobs: [{ id: "J", qualified: false, material_ready: null }] });
  assert.deepEqual(changed.spares, {
    movements: [{ id: "A", quantity: 20, confirmed: false }],
    plants: [{ name: "B", status: "unknown" }],
  });
  assert.deepEqual(saved, original);
  assert.deepEqual(draft.sheets, original.sheets);
});

test("tooling worksheet choices protect historical and returned plans and never assume fixture approval", () => {
  const saved = { tooling: { uses: [{ id: "left" }] }, sheets: { uses: { csv: "id\r\nleft\r\n" } } };
  assert.deepEqual(worksheetChoices(saved, true), []);
  assert.deepEqual(worksheetChoices({ ...saved, returns: { version: 2 } }, false), []);
  assert.deepEqual(worksheetChoices({ tooling: saved.tooling }, false), []);
  assert.deepEqual(worksheetChoices(saved, false), ["uses"]);
  const draft = detachWorksheets(editableConfirmations(saved), ["uses"]);
  assert.deepEqual(draft, {
    tooling: { uses: [{ id: "left", match: null, fixture_revision: null, approved_fixtures: [] }] },
  });
  assert.equal(saved.sheets.uses.csv, "id\r\nleft\r\n");
});

function estimate(): Saved {
  return {
    id: "00001",
    version: 7,
    usage_id: null,
    usage_version: null,
    input_sha256: "a".repeat(64),
    result_sha256: "b".repeat(64),
    inputs: {
      tooling: {
        order: "00042",
        facility: { site: "立地,Plant" },
        tool: { serial: "TOOL-8", revision: "B" },
      },
    },
    report: { sector: { pairs: 180 } },
  } as unknown as Saved;
}
test("return template keeps the forecast scope and cannot supply any invoice, payment or production facts", () => {
  const before = estimate();
  const first = template(before);
  const [header, row, last] = first.split("\r\n");
  assert.equal(header.split(",").length, 24);
  assert.equal(last, "");
  assert.equal(row, ',00042,00001,7,"立地,Plant",TOOL-8,B,USD' + ",".repeat(16));
  const after = { ...before, version: 8, inputs: { ...before.inputs, returns: anchor(before) } };
  assert.equal(template(after), first);
  assert.deepEqual(anchor(after), anchor(before));
  const linked = { ...after, usage_id: "external-reference", usage_version: 4 };
  assert.match(template(linked), /\r\n,00042,external-reference,4,/);
});
test("reject formulas, oversized files and invalid UTF-8 and hash the exact bytes including a BOM", async () => {
  const saved = estimate();
  (saved.inputs.tooling as Record<string, string>).order = "=1+1";
  assert.throws(() => template(saved));
  const file = new File(["\ufeffA,B\r\n1,2\r\n"], "practice.csv");
  const result = await readReturn(saved, file);
  assert.equal(
    result.returns.file_sha256,
    createHash("sha256")
      .update(Buffer.from(await file.arrayBuffer()))
      .digest("hex"),
  );
  assert.equal(result.returns.csv.charCodeAt(0), 0xfeff);
  for (const bytes of [new Uint8Array([255, 252]), new Uint8Array(500001), new Uint8Array(0)])
    await assert.rejects(() => readReturn(saved, new File([bytes], "invalid.csv")));
});
test("a reference match preserves criticality, clears the assumed price and leaves unrelated uses alone", () => {
  const inputs = {
    spares: {
      scope: { duty: "label holder", allowed: [] },
      baseline: { drawing: "B" },
      usages: [
        { duty: "label holder", criticality: "noncritical", revision: "B", match: "missing" },
        { duty: "outdoor", criticality: null },
      ],
      cost: { price_cents: 800 },
    },
  };
  const ref = {
    active: true,
    design: { part_number: "001", revision: "B" },
    site: "S",
    duty: "label holder",
    program: "Demo",
    variant: "A",
    occurrence: "1",
    mesh_hash: "a".repeat(64),
  } as Usage;
  const sample = { sector: "spares", inputs } as unknown as Simulation;
  const result = matchReference(sample, ref).spares as typeof inputs.spares;
  assert.equal(inputs.spares.cost.price_cents, 800);
  assert.equal(result.cost.price_cents, null);
  assert.equal(result.usages[0].criticality, "noncritical");
  assert.equal(result.usages[0].match, "id");
  assert.equal(inputs.spares.usages[0].match, "missing");
  assert.deepEqual(result.scope.allowed, []);
  assert.deepEqual(result.usages[1], inputs.spares.usages[1]);
  for (const mismatch of [
    { active: false },
    { duty: "unclassified" },
    { design: { ...ref.design, revision: "A" } },
  ])
    assert.throws(() => matchReference(sample, { ...ref, ...mismatch }));
});
