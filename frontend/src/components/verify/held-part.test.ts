import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import test from "node:test";
import { createHeldPartReader } from "./held-part.ts";

const email = "visitor@example.test";
const file = new File(["solid"], "part.step");

test("replaying the effect while usage loads consumes once and delivers to the new listener", async () => {
  const usage = Promise.withResolvers<boolean>();
  let reads = 0;
  let takes = 0;
  const listen = createHeldPartReader(
    () => { reads++; return usage.promise; },
    async (owner) => { assert.equal(owner, email); takes++; return file; },
  );
  const received: (File | null)[] = [];
  const stop = listen(email, () => assert.fail("unmounted listener"));
  stop();
  const detach = listen(email, (held, required) => {
    assert.equal(required, false);
    received.push(held);
  });
  assert.equal(takes, 0);
  usage.resolve(false);
  await nextTurn();
  detach();
  listen(email, () => assert.fail("a later material change must not replay the file"));
  await nextTurn();
  assert.equal(reads, 1);
  assert.equal(takes, 1);
  assert.deepEqual(received, [file]);
});

test("a phone requirement survives a listener change during the file read", async () => {
  const lookup = Promise.withResolvers<File | null>();
  let takes = 0;
  const listen = createHeldPartReader(async () => true, () => { takes++; return lookup.promise; });
  const stop = listen(email, () => assert.fail("old callback"));
  await nextTurn();
  assert.equal(takes, 1);
  stop();
  let waiting: File | null = null;
  listen(email, (held, required) => {
    assert.equal(required, true);
    waiting = held;
  });
  lookup.resolve(file);
  await nextTurn();
  assert.equal(takes, 1);
  assert.equal(waiting, file);
});

test("leaving before usage returns preserves the held file for the next visit", async () => {
  let takes = 0;
  const listen = createHeldPartReader(async () => false, async () => { takes++; return file; });
  const stop = listen(email, () => assert.fail("unmounted callback"));
  stop();
  await nextTurn();
  assert.equal(takes, 0);
  listen(email, (held) => assert.equal(held, file));
  await nextTurn();
  assert.equal(takes, 1);
});

test("a file read for a previous account can never reach the new account", async () => {
  const first = Promise.withResolvers<File | null>();
  const listen = createHeldPartReader(async () => false, async (owner) => owner === email ? first.promise : null);
  const stop = listen(email, () => assert.fail("previous account"));
  await nextTurn();
  stop();
  const received: (File | null)[] = [];
  listen("other@example.test", (held) => received.push(held));
  first.resolve(file);
  await nextTurn();
  assert.deepEqual(received, [null]);
});
