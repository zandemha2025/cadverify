import { test } from "node:test";
import assert from "node:assert/strict";
import { accountSubmit } from "./account-submit.ts";

test("double submit and switching sign-in methods never create two accounts", async () => {
  const form = accountSubmit();
  let requests = 0;
  const send = async () => { requests++; return new Response(); };
  const [first, second] = await Promise.all([form.send(send), form.send(send)]);
  assert(first?.ok);
  assert.equal(second, undefined);
  assert.equal(await form.send(send), undefined);
  assert.equal(requests, 1);
  form.reset();
  assert((await form.send(send))?.ok);
  assert.equal(requests, 2);
});

test("invalid credentials or a network failure allow an immediate retry", async () => {
  const form = accountSubmit();
  await assert.rejects(form.send(async () => { throw new Error("offline"); }), /offline/);
  assert.equal((await form.send(async () => new Response(null, { status: 401 })))?.status, 401);
  assert((await form.send(async () => new Response()))?.ok);
});

test("late responses cannot release a later attempt", async () => {
  const form = accountSubmit();
  let finish!: (value: Response) => void;
  const waiting = form.send(() => new Promise(resolve => { finish = resolve; }));
  form.reset();
  assert((await form.send(async () => new Response()))?.ok);
  finish(new Response(null, { status: 400 }));
  assert.equal(await waiting, undefined);
  assert.equal(await form.send(async () => new Response()), undefined);
});
