import assert from "node:assert/strict";
import { test } from "node:test";
import type * as React from "react";
import { trapFocus } from "./focus.ts";

function dialog() {
  const doc = { activeElement: null as unknown };
  const control = (visible = true) => ({
    offsetParent: visible ? {} : null,
    focus() { doc.activeElement = this; },
  });
  const first = control();
  const hidden = control(false);
  const last = control();
  const root = {
    ownerDocument: doc,
    querySelectorAll: () => [first, last, hidden],
    focus() { doc.activeElement = this; },
  };
  return { doc, first, last, root };
}

function key(key = "Tab", shiftKey = false) {
  return {
    key, shiftKey, prevented: false, stopped: false,
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; },
  };
}

test("Tab and Shift+Tab wrap within visible dialog controls", () => {
  const { doc, first, last, root } = dialog();
  const forward = key();
  last.focus();
  trapFocus(forward as unknown as React.KeyboardEvent, root as unknown as HTMLElement, () => {});
  assert.equal(doc.activeElement, first);
  assert.equal(forward.prevented, true);

  const backward = key("Tab", true);
  trapFocus(backward as unknown as React.KeyboardEvent, root as unknown as HTMLElement, () => {});
  assert.equal(doc.activeElement, last);
  assert.equal(backward.prevented, true);
});

test("Tab from a scrollable results area returns to a control instead of escaping", () => {
  const { doc, first, root } = dialog();
  doc.activeElement = { role: "listbox" };
  const e = key();
  trapFocus(e as unknown as React.KeyboardEvent, root as unknown as HTMLElement, () => {});
  assert.equal(doc.activeElement, first);
  assert.equal(e.prevented, true);
});

test("normal Tab movement within the dialog stays native", () => {
  const { first, root } = dialog();
  first.focus();
  const e = key();
  trapFocus(e as unknown as React.KeyboardEvent, root as unknown as HTMLElement, () => {});
  assert.equal(e.prevented, false);
});

test("Escape from any descendant closes the dialog and does not reach another overlay", () => {
  const { root } = dialog();
  const e = key("Escape");
  let closed = 0;
  trapFocus(e as unknown as React.KeyboardEvent, root as unknown as HTMLElement, () => closed++);
  assert.equal(closed, 1);
  assert.equal(e.prevented, true);
  assert.equal(e.stopped, true);
});

test("a dialog with no enabled controls keeps focus on its container", () => {
  const { doc, root } = dialog();
  root.querySelectorAll = () => [];
  const e = key();
  trapFocus(e as unknown as React.KeyboardEvent, root as unknown as HTMLElement, () => {});
  assert.equal(doc.activeElement, root);
  assert.equal(e.prevented, true);
});
