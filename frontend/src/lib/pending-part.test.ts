import { test } from "node:test";
import assert from "node:assert/strict";

import {
  browserPendingPartStore,
  holdPendingPart,
  normalizeEmail,
  peekPendingPart,
  peekPendingPartFor,
  takePendingPart,
  PENDING_PART_TTL_MS,
  type PendingPartRecord,
  type PendingPartStore,
} from "./pending-part.ts";

type MemoryStore = PendingPartStore & { record?: PendingPartRecord };

function memoryStore(): MemoryStore {
  const store: MemoryStore = {
    async get() { return store.record; },
    async set(record) { store.record = record; },
    async consume() {
      const record = store.record;
      store.record = undefined;
      return record;
    },
  };
  return store;
}

const part = () => new File([new Uint8Array([1, 2, 3])], "bracket-rev4.step", { type: "application/step", lastModified: 1700000000000 });

test("a held part checks itself once, for the account that dropped it", async () => {
  const store = memoryStore();
  assert.equal(await holdPendingPart(store, part(), "Austin.Lee+cad@gmail.com", 1000), true);
  assert.deepEqual(await peekPendingPart(store, 2000), { name: "bracket-rev4.step", email: "austinlee@gmail.com" });
  const file = await takePendingPart(store, "austinlee@gmail.com", 2000);
  assert.ok(file);
  assert.equal(file.name, "bracket-rev4.step");
  assert.equal(file.type, "application/step");
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), new Uint8Array([1, 2, 3]));
  assert.equal(await takePendingPart(store, "austinlee@gmail.com", 2000), null);
});

test("another account on the same browser never receives the held part", async () => {
  const store = memoryStore();
  await holdPendingPart(store, part(), "austin@acme-aero.com", 1000);
  assert.equal(await takePendingPart(store, "someone-else@acme-aero.com", 2000), null);
  assert.equal(store.record, undefined, "cleared rather than kept for the next sign-in");
});

test("two tabs cannot both consume the same saved part", async () => {
  const store = memoryStore();
  await holdPendingPart(store, part(), "first@example.test");
  const results = await Promise.all([takePendingPart(store, "first@example.test"), takePendingPart(store, "first@example.test")]);
  assert.equal(results.filter(Boolean).length, 1);
});

test("a failed deletion never returns a file that could run again", async () => {
  const store = memoryStore();
  await holdPendingPart(store, part(), "first@example.test");
  store.consume = async () => { throw new Error("transaction aborted"); };
  assert.equal(await takePendingPart(store, "first@example.test"), null);
});

test("held parts expire", async () => {
  const store = memoryStore();
  await holdPendingPart(store, part(), "austin@acme-aero.com", 0);
  assert.equal(await peekPendingPart(store, PENDING_PART_TTL_MS + 1), null);
  assert.equal(await takePendingPart(store, "austin@acme-aero.com", PENDING_PART_TTL_MS + 1), null);
});

test("empty, oversized or unstorable parts are refused, not thrown", async () => {
  const store = memoryStore();
  assert.equal(await holdPendingPart(store, new File([], "empty.stl"), "a@b.co"), false);
  assert.equal(await holdPendingPart(store, part(), "no-email"), false);
  const broken: PendingPartStore = { ...memoryStore(), get: async () => { throw new Error("blocked"); }, set: async () => { throw new Error("blocked"); } };
  assert.equal(await holdPendingPart(broken, part(), "a@b.co"), false);
  assert.equal(await takePendingPart(broken, "a@b.co"), null);
  assert.equal(await peekPendingPart(broken), null);
});

test("email normalization matches the backend", () => {
  assert.equal(normalizeEmail("J.Doe+test@Gmail.com"), "jdoe@gmail.com");
  assert.equal(normalizeEmail("j.doe+test@acme.com"), "j.doe@acme.com");
});

test("an IndexedDB transaction abort never promises a saved file", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  const transaction = {
    error: new Error("late quota failure"),
    onabort: null as (() => void) | null,
    objectStore: () => ({
      openCursor: () => ({}),
      put: () => {
        const put = { onsuccess: null as (() => void) | null };
        queueMicrotask(() => { put.onsuccess?.(); transaction.onabort?.(); });
        return put;
      },
    }),
  };
  const open = () => {
    const req = {
      result: { transaction: () => transaction, close() {} },
      onsuccess: null as (() => void) | null,
    };
    queueMicrotask(() => req.onsuccess?.());
    return req;
  };
  Object.defineProperty(globalThis, "indexedDB", { value: { open }, configurable: true });
  try {
    assert.equal(await holdPendingPart(browserPendingPartStore(), part(), "first@example.test"), false);
  } finally {
    if (previous) Object.defineProperty(globalThis, "indexedDB", previous);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  }
});

test("a phone prompt shows only this account’s accepted file and leaves it available after reload", async () => {
  const store = memoryStore();
  const owner = "austinlee@gmail.com";
  assert(await holdPendingPart(store, part(), owner));
  assert.equal(await peekPendingPartFor(store, "other@example.test"), null);
  for (const email of ["Austin.Lee+cad@gmail.com", owner]) {
    assert.deepEqual(await peekPendingPartFor(store, email), { name: part().name, email: owner });
  }
  assert.equal((await takePendingPart(store, owner))?.name, part().name);
  assert.equal(await peekPendingPartFor(store, owner), null);
});
