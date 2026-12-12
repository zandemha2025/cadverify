import assert from "node:assert/strict";
import test from "node:test";
import { pressureInput, readPressureScreen } from "./pressure-screen-model.ts";

const inputs = { rated_pressure_bar: 100, material_grade: "316L", units: "mm" };
const issue = { code: "PRESSURE_SCREEN_PASS", message: "Geometry screen", measured_value: 10, required_value: 4.14 };
const body = { inputs, mesh_hash: "part", review_status: "unreviewed", issue };

test("the screen requires a separate rating, grade and explicit STL units", () => {
  for (const bad of ["", "0", "-10", "1001", "1,000", "1e2", "0x63", "NaN", "١٠٠"]) {
    assert.equal(pressureInput(bad, "316L", true, "mm"), null);
  }
  assert.equal(pressureInput("100", "", true, "mm"), null);
  assert.equal(pressureInput("100", "316L", true, ""), null);
  assert.deepEqual(pressureInput("100", "316L", true, "mm"), inputs);
  assert.deepEqual(pressureInput("1000", "316L", false, ""), { ...inputs, rated_pressure_bar: 1000, units: null });
});

test("a historical pass, fail or margin can never become a present recommendation", () => {
  for (const code of ["PRESSURE_SCREEN_PASS", "PRESSURE_SCREEN_FAIL", "PRESSURE_SCREEN_MARGIN_UNRESOLVED", "OTHER"]) {
    assert.equal(readPressureScreen({ ...body, issue: { ...issue, code } }, "part", inputs), null);
  }
});

test("only matched declarations and an explicit referral can show a geometric measurement", () => {
  const measured = {
    code: "PRESSURE_SCREEN_UNAVAILABLE", message: "The geometry is unreviewed.",
    measured_value: 9.994, measurement_unit: "mm",
  };
  const current = { ...body, issue: measured, referral_required: true, review_gaps: ["duty", "independent_review"] };
  const result = readPressureScreen(current, "part", inputs);
  assert.equal(result?.heading, "Specialist review required");
  assert.match(result?.message ?? "", /9.994 mm/);
  assert.match(result?.message ?? "", /unreviewed/i);
  assert.deepEqual(result?.gaps, ["duty", "independent review"]);
  for (const bad of [null, {}, { ...current, mesh_hash: "other" }, { ...current, referral_required: false },
    { ...current, review_status: "approved" }, { ...current, review_gaps: [] },
    { ...current, inputs: { ...inputs, units: "inch" } }, { ...current, inputs: { ...inputs, rated_pressure_bar: 101 } },
    { ...current, inputs: { ...inputs, material_grade: "4140" } }, { ...current, issue: { ...measured, required_value: 1 } },
    { ...current, issue: { ...measured, measurement_unit: "inch" } },
    { ...current, issue: { ...measured, measured_value: NaN } }]) {
    assert.equal(readPressureScreen(bad, "part", inputs), null);
  }
  const noMeasurement = readPressureScreen({ ...current, issue: {
    code: measured.code, message: "Geometry measurement is unavailable.",
  }, review_gaps: ["geometry", "duty"] }, "part", inputs);
  assert.equal(noMeasurement?.heading, "Specialist review required");
  assert.doesNotMatch(noMeasurement?.message ?? "", /[0-9]+(\.[0-9]+)? mm/);
});
