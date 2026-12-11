import test from "node:test";
import assert from "node:assert/strict";
import { reconcileSavedDraft } from "./requirements-draft.ts";
import { draftFrom } from "./specs.ts";

test("a late save response preserves newer typing, including a return to the previous value", () => {
  const before = { max_temp_c: "" };
  const submitted = { max_temp_c: "120.0" };
  const saved = { max_temp_c: "120" };
  assert.deepEqual(reconcileSavedDraft(submitted, before, saved, submitted), saved);
  const newer = { max_temp_c: "150" };
  assert.equal(reconcileSavedDraft(newer, before, saved, submitted), newer);
  assert.equal(reconcileSavedDraft(before, before, saved, submitted), before);
  // The saved response becomes the new basis; its context update must not erase the retained edit.
  assert.equal(reconcileSavedDraft(before, saved, saved), before);
});

test("saving another section or receiving a saved update preserves an advanced-spec draft", () => {
  const before = draftFrom(null);
  const edited = { ...before, finishes: ["bead_blast"], ra: "not a number" };
  assert.equal(reconcileSavedDraft(edited, before, draftFrom(null)), edited);
  const remote = draftFrom({ finishes: ["anodize_ii"] });
  assert.equal(reconcileSavedDraft(edited, before, remote), edited);
  assert.equal(reconcileSavedDraft(before, before, remote), remote);
});
