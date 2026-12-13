import { test } from "node:test";
import assert from "node:assert/strict";

import {
  createPartSubmission,
  holdPendingPart,
  normalizeEmail,
  peekPendingPart,
  takePendingPart,
  PENDING_PART_TTL_MS,
  type PendingPartRecord,
  type PendingPartStore,
} from "./pending-part.ts";

function memoryStore(): PendingPartStore & { record?: PendingPartRecord } {
  const store: PendingPartStore & { record?: PendingPartRecord } = {
    async get() { return store.record; },
    async set(record) { store.record = record; },
    async consume(attempt?: string) {
      const record = store.record;
      if (attempt && attempt !== record?.attempt) return;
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

test("a blocked save sends nothing, then retry posts just once until navigation", async () => {
  const store = memoryStore();
  const save = store.set;
  store.set = async () => { throw new Error("full disk"); };
  const form = createPartSubmission(store);
  let posts = 0;
  const send = async () => {
    assert.equal(store.record?.email, "first@example.test");
    posts += 1;
    return new Response();
  };
  const submit = () => form.post(part(), "first@example.test", send);
  await assert.rejects(submit, /save your file/);
  assert.equal(posts, 0);
  store.set = save;
  const [success, concurrent] = await Promise.all([submit(), submit()]);
  assert.equal(success?.ok, true);
  assert.equal(concurrent, undefined);
  assert.equal(await submit(), undefined);
  assert.equal(posts, 1);
  assert.equal((await takePendingPart(store, "first@example.test"))?.name, part().name);
});

test("a visitor can remove the file and continue without browser storage", async () => {
  const store = memoryStore();
  store.set = async () => { throw new Error("blocked"); };
  const form = createPartSubmission(store);
  const send = async () => new Response();
  await assert.rejects(form.post(part(), "first@example.test", send), /save your file/);
  assert.equal((await form.post(null, "first@example.test", send))?.ok, true);
  assert.equal(store.record, undefined);
});

test("an IndexedDB abort after a successful put still prevents the account request", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  const transaction = {
    error: new Error("late quota failure"),
    onabort: null as (() => void) | null,
    objectStore: () => ({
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
    let posted = false;
    await assert.rejects(createPartSubmission().post(part(), "first@example.test", async () => {
      posted = true;
      return new Response();
    }), /save your file/);
    assert.equal(posted, false);
  } finally {
    if (previous) Object.defineProperty(globalThis, "indexedDB", previous);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  }
});

test("bad credentials, network failures and changing email discard the attempted file", async () => {
  const store = memoryStore();
  const form = createPartSubmission(store);
  const email = "first@example.test";
  await form.post(part(), email, async () => new Response(null, { status: 401 }));
  assert.equal(store.record, undefined);
  await assert.rejects(form.post(part(), email, async () => { throw new Error("offline"); }), /offline/);
  assert.equal(store.record, undefined);
  await form.post(part(), email, async () => new Response());
  assert.ok(await peekPendingPart(store));
  await form.reset();
  assert.equal(store.record, undefined);
});

test("late failure cannot discard a newer attempt in another tab, even with the same name and account", async () => {
  const store = memoryStore();
  const email = "first@example.test";
  const older = createPartSubmission(store);
  const newer = createPartSubmission(store);
  await older.post(part(), email, async () => {
    await newer.post(part(), email, async () => new Response());
    return new Response(null, { status: 401 });
  });
  assert.ok(await takePendingPart(store, email));
});
