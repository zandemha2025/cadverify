import assert from "node:assert/strict";
import { test } from "node:test";
import { canPickStoredMaterial, declaredMaterial, materialSource, recheckMaterial, selectedMaterial, storedOptions } from "./material-choice.ts";

test("stored uploads omit an unanswered question and preserve an explicit plastic choice", () => {
  assert.deepEqual(storedOptions({ orientation: null }), {});
  assert.deepEqual(storedOptions({ orientation: null, materialClass: "polymer" }), { material_class: "polymer" });
  assert.deepEqual(storedOptions({ orientation: "rotation:1", materialClass: "steel" }), {
    material_class: "steel",
    orientation: "rotation:1",
  });
});

test("the picker closes before the worker request leaves the browser", () => {
  for (const phase of ["hashing", "uploading", "finishing"] as const) assert.equal(canPickStoredMaterial(phase), true);
  for (const phase of ["starting", "queued", "fetching", "pricing", "failed", "done"] as const) {
    assert.equal(canPickStoredMaterial(phase), false);
  }
});

test("rechecks carry a recorded declaration, including polymer, without promoting estimates or CAD annotations", () => {
  for (const material_class of ["polymer", "aluminum"]) {
    for (const provenance of ["DEFAULT", "CAD", "USER"]) {
      const assumptions = [{ name: "region", provenance: "USER" }, { name: "material_class", provenance }];
      assert.equal(declaredMaterial({ material_class, assumptions }), provenance === "USER" ? material_class : undefined);
      assert.equal(materialSource({ material_class, assumptions }), provenance);
    }
    assert.equal(declaredMaterial({ material_class }), undefined);
  }
  assert.equal(declaredMaterial(null), undefined);
});

test("a matching inference explains an automatic estimate without declaring it", () => {
  const cost = {
    material_class: "aluminum", material_inference: { material_class: "aluminum" },
    assumptions: [{ name: "material_class", provenance: "DEFAULT" }],
  };
  assert.equal(materialSource(cost), "INFERRED");
  assert.equal(materialSource({ ...cost, material_class: "steel" }), "DEFAULT");
  assert.equal(materialSource({ material_class: "steel" }), null);
  assert.equal(materialSource(null), null);
  for (const provenance of ["USER", "CAD"]) {
    assert.equal(materialSource({ ...cost, assumptions: [{ name: "material_class", provenance }] }), provenance);
  }
});

test("the displayed check controls re-pricing even if newer saved records use another material", () => {
  const saved = { material_class: "polymer", assumptions: [{ name: "material_class", provenance: "USER" }] };
  const automatic = { materialClass: "polymer", materialChosen: false };
  assert.equal(recheckMaterial(undefined, null, null), undefined);
  assert.equal(recheckMaterial(undefined, null, saved), "polymer");
  assert.equal(recheckMaterial(undefined, null, { ...saved, assumptions: [] }), null);
  assert.equal(recheckMaterial(undefined, automatic, saved), null);
  assert.equal(recheckMaterial("polymer", automatic, saved), "polymer");
  assert.equal(recheckMaterial(null, { ...automatic, materialChosen: true }, saved), null);
});

test("a first check, retry or worker handoff only sends an explicit choice", () => {
  const initial = { materialClass: "polymer", materialChosen: false };
  const automatic = selectedMaterial(initial);
  assert.equal(automatic, null);
  assert.equal(selectedMaterial({ ...initial, materialClass: "aluminum" }), null);
  const confirmed = selectedMaterial({ ...initial, materialChosen: true });
  assert.equal(confirmed, "polymer");
  assert.notEqual(confirmed, automatic, "Picking the displayed default while pricing must trigger a new request");
  assert.equal(selectedMaterial({ materialClass: "steel", materialChosen: true }), "steel");
});
