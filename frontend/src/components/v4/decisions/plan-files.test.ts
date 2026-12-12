import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Usage } from "./domain.ts";
import type { Saved, Simulation } from "./simulation.ts";
import { anchor, matchReference, readReturn, template } from "./plan-files.ts";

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
test("practice CSV preserves leading zeros, quoted sites and the original forecast on correction", () => {
  const before = estimate();
  const first = template(before);
  assert.match(first, /00019,00042,00001,7,"立地,Plant",TOOL-8,B,USD/);
  assert.ok(first.endsWith(",,paid\r\n"));
  const after = { ...before, version: 8, inputs: { ...before.inputs, returns: anchor(before) } };
  assert.equal(template(after), first);
  assert.deepEqual(anchor(after), anchor(before));
  const linked = { ...after, usage_id: "external-reference", usage_version: 4 };
  assert.match(template(linked), /00019,00042,external-reference,4,/);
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
      scope: { duty: "label holder" },
      baseline: { drawing: "B" },
      usages: [
        { duty: "label holder", criticality: "noncritical", revision: "B" },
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
  assert.deepEqual(result.usages[1], inputs.spares.usages[1]);
  for (const mismatch of [
    { active: false },
    { duty: "unclassified" },
    { design: { ...ref.design, revision: "A" } },
  ])
    assert.throws(() => matchReference(sample, { ...ref, ...mismatch }));
});
