import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  browserPendingPartStore,
  holdPendingPart,
  peekPendingPartFor,
  takePendingPart,
  PENDING_PART_MAX_BYTES,
  PENDING_PART_TTL_MS,
} from "./pending-part.ts";

const owner = { userId: 17, orgId: "plant-a" };
const otherSite = { ...owner, orgId: "plant-b" };
const colleague = { ...owner, userId: 18 };
const part = (name = "支架-rev4.step") => new File([new Uint8Array([1, 2, 3])], name, {
  type: "application/step", lastModified: 1700000000000,
});

// Small IndexedDB stand-in. Each queued transaction sees the last commit.
// Abort after all requests have succeeded to exercise the commit boundary.
function fixture(t: TestContext) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  const db = { rows: new Map<string, unknown>(), abort: false, blocked: false, opens: 0 };
  function transaction() {
    const puts = new Map<string, unknown>();
    type Row = { key: unknown; value: unknown; delete(): void; continue(): void };
    const cursor = { result: null as Row | null, onsuccess: null as (() => void) | null };
    const tx = {
      error: new Error("late quota failure"),
      onabort: null as (() => void) | null,
      oncomplete: null as (() => void) | null,
      objectStore: () => ({
        openCursor: () => cursor,
        put: (value: unknown, key: unknown) => puts.set(JSON.stringify(key), value),
      }),
    };
    queueMicrotask(() => {
      const next = new Map([...db.rows, ...puts]);
      for (const [key, value] of next) {
        let advance = false;
        cursor.result = { key: JSON.parse(key), value, delete: () => next.delete(key), continue: () => { advance = true; } };
        cursor.onsuccess?.();
        if (!advance) break;
      }
      cursor.result = null;
      cursor.onsuccess?.();
      if (db.abort) return tx.onabort?.();
      db.rows = next;
      tx.oncomplete?.();
    });
    return tx;
  }
  function open() {
    db.opens++;
    if (db.blocked) throw new Error("Storage unavailable");
    const req = { result: { transaction, close() {} }, onsuccess: null as (() => void) | null };
    queueMicrotask(() => req.onsuccess?.());
    return req;
  }
  Object.defineProperty(globalThis, "indexedDB", { value: { open }, configurable: true });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "indexedDB", previous);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  });
  return { db, store: browserPendingPartStore() };
}

test("a held file belongs to exactly one account and workspace, with no email saved", async t => {
  const { db, store } = fixture(t);
  assert(await holdPendingPart(store, part(), owner, 1000));
  const saved = db.rows.get(JSON.stringify([owner.userId, owner.orgId]));
  assert.ok(saved && typeof saved === "object");
  assert.equal("email" in saved, false);
  for (const mismatch of [colleague, otherSite, { ...owner, orgId: "PLANT-A" }]) {
    assert.equal(await peekPendingPartFor(store, mismatch, 1100), null);
    assert.equal(await takePendingPart(store, mismatch, 1100), null);
  }
  for (const tab of [store, browserPendingPartStore()]) {
    assert.deepEqual(await peekPendingPartFor(tab, owner, 1200), { name: part().name });
  }
  const file = await takePendingPart(store, owner, 1300);
  assert.ok(file);
  assert.equal(file.name, part().name);
  assert.equal(file.type, "application/step");
  assert.equal(file.lastModified, part().lastModified);
  assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [1, 2, 3]);
  assert.equal(await takePendingPart(store, owner, 1400), null);
});

test("a replacement or a simultaneous take leaves unrelated valid files intact", async t => {
  const { store } = fixture(t);
  for (const [id, name] of [[owner, "a.step"], [otherSite, "b.step"], [colleague, "c.step"]] as const) {
    assert(await holdPendingPart(store, part(name), id));
  }
  assert(await holdPendingPart(store, part("latest.step"), owner));
  const tabs = await Promise.all([store, browserPendingPartStore()].map(tab => takePendingPart(tab, owner)));
  assert.deepEqual(tabs.map(f => f?.name ?? null).sort(), ["latest.step", null]);
  assert.equal((await takePendingPart(store, otherSite))?.name, "b.step");
  assert.equal((await takePendingPart(store, colleague))?.name, "c.step");
});

test("missing or malformed identity cannot open storage or clear another file", async t => {
  const { db, store } = fixture(t);
  assert(await holdPendingPart(store, part(), owner));
  const opens = db.opens;
  for (const id of [null, { ...owner, userId: 0 }, { ...owner, userId: 0.5 }, { ...owner, userId: Infinity },
    { ...owner, orgId: "" }, { ...owner, orgId: " plant-a " }, { ...owner, orgId: "a@example.test" }]) {
    assert.equal(await holdPendingPart(store, part(), id), false);
    assert.equal(await peekPendingPartFor(store, id), null);
    assert.equal(await takePendingPart(store, id), null);
  }
  assert.equal(db.opens, opens);
  assert.ok(await takePendingPart(store, owner));
});

test("the two-hour boundary, old email slots and invalid data are cleaned on another workspace's access", async t => {
  const { db, store } = fixture(t);
  assert(await holdPendingPart(store, part(), owner, 0));
  const now = PENDING_PART_TTL_MS;
  assert.deepEqual(await peekPendingPartFor(store, owner, now - 1), { name: part().name });
  assert(await holdPendingPart(store, part("fresh.step"), otherSite, now - 1));
  db.rows.set(JSON.stringify("pending"), { email: "old@example.test", file: part(), savedAt: now });
  db.rows.set(JSON.stringify([colleague.userId, colleague.orgId]), null);
  assert.deepEqual(await peekPendingPartFor(store, otherSite, now), { name: "fresh.step" });
  assert.equal(db.rows.size, 1);
  assert.equal(await takePendingPart(store, owner, now), null);
  assert.ok(await takePendingPart(store, otherSite, now));
});

test("future, misplaced, legacy and malformed rows cannot disclose even a filename", async t => {
  const { db, store } = fixture(t);
  const key = JSON.stringify([owner.userId, owner.orgId]);
  assert(await holdPendingPart(store, part(), owner, 1000));
  const valid = db.rows.get(key) as object;
  for (const fields of [{ savedAt: 2001 }, { savedAt: NaN }, { savedAt: -1 }, { userId: 18 },
    { orgId: "plant-b" }, { email: "old@example.test" }, { file: "invalid" }, { file: new Blob() },
    { name: "" }, { type: null }, { lastModified: Infinity }]) {
    db.rows.set(key, { ...valid, ...fields });
    assert.equal(await peekPendingPartFor(store, owner, 2000), null);
    assert.equal(db.rows.size, 0);
    db.rows.set(key, { ...valid, ...fields });
    assert.equal(await takePendingPart(store, owner, 2000), null);
    assert.equal(db.rows.size, 0);
  }
});

test("storage failures and empty or oversized files never promise a saved part", async t => {
  const { db, store } = fixture(t);
  const oversized = part();
  Object.defineProperty(oversized, "size", { value: PENDING_PART_MAX_BYTES + 1 });
  for (const file of [new File([], "empty.stl"), part(""), oversized]) {
    assert.equal(await holdPendingPart(store, file, owner), false);
  }
  db.blocked = true;
  assert.equal(await holdPendingPart(store, part(), owner), false);
  assert.equal(await peekPendingPartFor(store, owner), null);
  assert.equal(await takePendingPart(store, owner), null);
  db.blocked = false;
  db.abort = true;
  assert.equal(await holdPendingPart(store, part(), owner), false);
  assert.equal(db.rows.size, 0);
  db.abort = false;
  assert(await holdPendingPart(store, part(), owner));
  db.abort = true;
  assert.equal(await takePendingPart(store, owner), null);
  db.abort = false;
  assert.ok(await takePendingPart(store, owner));
});
