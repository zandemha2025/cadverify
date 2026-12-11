import assert from "node:assert/strict";
import { test } from "node:test";
import { readSingleKeyShortcuts, writeSingleKeyShortcuts } from "./single-key-shortcuts.ts";

test("single-character shortcuts require an explicit opt-in and remember both choices", () => {
  let saved: string | null = null;
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: () => saved,
    setItem: (_key: string, value: string) => { saved = value; },
  } });
  try {
    assert.equal(readSingleKeyShortcuts(), false);
    saved = "true";
    assert.equal(readSingleKeyShortcuts(), false);
    writeSingleKeyShortcuts(true);
    assert.equal(readSingleKeyShortcuts(), true);
    writeSingleKeyShortcuts(false);
    assert.equal(readSingleKeyShortcuts(), false);

    Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw new Error("Storage blocked"); } });
    assert.equal(readSingleKeyShortcuts(), false);
    assert.doesNotThrow(() => writeSingleKeyShortcuts(true));
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
