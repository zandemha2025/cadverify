import assert from "node:assert/strict";
import test from "node:test";
import { recordView } from "./record-view.ts";

test("a fresh price of the same file cannot inherit the previous price's edits or pending saves", () => {
  const a = recordView(null, "A");
  const checking = recordView(a, null);
  const b = recordView(checking, "B");
  assert.notEqual(b?.key, a?.key);
  assert.notEqual(recordView(b, "A")?.key, b?.key);
});

test("waiting for prices or getting the same record back preserves the draft and selections", () => {
  const pending = recordView(null, null);
  const a = recordView(pending, "A");
  assert.equal(pending?.key, a?.key);
  assert.equal(recordView(a, null), a);
  assert.equal(recordView(a, "A"), a);
  const b = recordView(a, "B");
  assert.equal(recordView(recordView(b, null), "B"), b);
});
