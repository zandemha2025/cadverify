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

test("only a measured result for the requested part, rating, grade and units can appear above the estimate", () => {
  assert.equal(readPressureScreen(body, "part", inputs)?.heading, "Measured above estimate");
  for (const bad of [null, {}, { ...body, mesh_hash: "other" }, { ...body, inputs: { ...inputs, units: "inch" } },
    { ...body, inputs: { ...inputs, rated_pressure_bar: 101 } }, { ...body, inputs: { ...inputs, material_grade: "4140" } },
    ...[{ code: "OTHER" }, { measured_value: undefined }, { required_value: 0 }, { measured_value: 3 }]
      .map((patch) => ({ ...body, issue: { ...issue, ...patch } }))]) {
    assert.equal(readPressureScreen(bad, "part", inputs), null);
  }
  for (const [code, heading] of [
    ["PRESSURE_SCREEN_UNAVAILABLE", "Screen unavailable"],
    ["PRESSURE_SCREEN_FAIL", "Measured below estimate"],
    ["PRESSURE_SCREEN_MARGIN_UNRESOLVED", "Margin unresolved"],
  ]) {
    const result = readPressureScreen({ ...body, issue: { ...issue, measured_value: 3, code } }, "part", inputs);
    assert.equal(result?.heading, heading);
  }
});
