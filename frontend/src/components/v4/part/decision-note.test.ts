import test from "node:test";
import assert from "node:assert/strict";
import { decisionNote, savedDecisionNote } from "./decision-note.ts";

test("the part-owned decision draft survives view changes and stays with its record", () => {
  const draft = { recordId: "record-a", text: "Compare supplier lead time" };
  assert.equal(decisionNote(draft, "record-a", "Saved rationale"), draft.text);
  assert.equal(decisionNote(draft, "record-b", "Another rationale"), "Another rationale");
  assert.equal(decisionNote(null, "record-a", null), "");
  assert.equal(decisionNote({ ...draft, text: "" }, "record-a", "Saved rationale"), "");
});

test("saving clears only the submitted draft and keeps typing done during the request", () => {
  const draft = { recordId: "record-a", text: "Compare supplier lead time" };
  assert.equal(savedDecisionNote(draft, "record-a", draft.text), null);
  assert.equal(savedDecisionNote(draft, "record-a", "An earlier draft"), draft);
  assert.equal(savedDecisionNote(draft, "record-b", draft.text), draft);
});
