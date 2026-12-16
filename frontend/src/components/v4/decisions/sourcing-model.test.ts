import assert from "node:assert/strict";
import { test } from "node:test";
import { fields, receiptChargeFields, receiptCharges } from "./sourcing-model.ts";

const lot: Record<string, string> = {
  tooling: "100",
  setup: "10",
  freight: "50",
  tax: "5",
  inspection: "15.123456",
  minimum: "0",
};

test("a receipt keeps its inspection plan, unit inspection cost and six lot charges separate", () => {
  const form = new FormData();
  form.append("inspection", "FAI");
  form.append("job_inspection_cost", "1");
  for (const { key, name } of receiptChargeFields) form.append(name, lot[key]);
  assert.deepEqual(receiptCharges(form), lot);
  assert.deepEqual(form.getAll("inspection"), ["FAI"]);
  assert.equal(form.get("job_inspection_cost"), "1");
});

test("a numeric inspection requirement cannot supply an unknown charge or replace zero", () => {
  const form = new FormData();
  form.append("inspection", "100");
  assert.equal(receiptCharges(form).inspection, "");
  const input = receiptChargeFields.find(({ key }) => key === "inspection");
  assert.ok(input);
  form.append(input.name, "0");
  assert.equal(receiptCharges(form).inspection, "0");
  assert.deepEqual(fields(form, ["inspection"]), { inspection: "100" });
});
