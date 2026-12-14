import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { decodeEvents, verifyConversion } from "./activation-events.mjs";

const capture = { base: "http://127.0.0.1:3123", consentedAt: 100, selectedAt: 1000, requestedAt: 1000, focusedAt: 1000 };
const at = (row, time) => ({ ...row, timestamp: new Date(time).toISOString() });
const event = (event, id, more = {}) => ({
  event, timestamp: new Date(1000).toISOString(),
  properties: { distinct_id: id, $current_url: capture.base + "/", ...more },
});
const view = event("$pageview", "visitor", { surface: "site", $pathname: "/", status: "signed_out" });
const click = event("site_create_account_clicked", "visitor");
const identify = event("$identify", "member", { $anon_distinct_id: "visitor" });
const signup = event("signup_completed", "member", { auth_provider: "password" });
const ready = event("saved_part_result_ready", "member");
const open = event("saved_part_result_opened", "member");
const sync = event("account_context_synced", "member");
const good = [view, click, identify, signup, ready, open, sync];
const visit = [at(view, 100), at(click, 200), at(identify, 300), at(signup, 400), at(ready, 700), at(open, 1100), at(sync, 1200)];
const timing = { ...capture, selectedAt: 600, requestedAt: 900 };

test("one consented homepage, password signup and result can be joined despite batched delivery", () => {
  const proof = verifyConversion([signup, open, view, sync, identify, click, ready], ["private-id"], capture);
  assert.deepEqual(proof, { signedOutVisits: 1, accountClicks: 1, passwordSignups: 1, joined: true, resultsReady: 1, resultsOpened: 1 });
  assert.doesNotMatch(JSON.stringify(proof), /visitor|member/);
});

test("capture follows consent, the visit, signup and focus even when account updates arrive late", () => {
  assert(verifyConversion(visit.toReversed(), [], timing).joined);
  assert(verifyConversion([...visit.with(2, at(identify, 520)), at(sync, 1300)], [], timing).joined);
  for (const [index, time] of [[0, 99], [0, 201], [1, 401], [3, 601], [5, 999]]) {
    assert.throws(() => verifyConversion(visit.with(index, at(visit[index], time)), [], timing));
  }
  assert.throws(() => verifyConversion([...visit, at(event("other", "visitor"), 99)], [], timing));
  assert.throws(() => verifyConversion(visit, [], { ...timing, consentedAt: undefined }));
  assert.throws(() => verifyConversion(visit, [], { ...timing, consentedAt: 0 }));
});

test("one ready event belongs to this signup and precedes focus regardless of delivery order", () => {
  assert.equal(verifyConversion(visit.toReversed(), [], timing).resultsReady, 1);
  assert.throws(() => verifyConversion([...visit, ready], [], timing));
  for (const other of [
    event(ready.event, "another"),
    event(ready.event, "member", { $current_url: "https://example.invalid/" }),
    at(ready, 599),
    at(ready, 901),
  ]) assert.throws(() => verifyConversion(visit.with(4, other), [], timing));
});

test("a queued opening cannot claim a later click on Open result", () => {
  for (const selectedAt of [undefined, 399, 701]) {
    assert.throws(() => verifyConversion(visit, [], { ...timing, selectedAt }));
  }
  for (const requestedAt of [undefined, 699, 1001, 1200]) {
    assert.throws(() => verifyConversion(visit, [], { ...timing, requestedAt }));
  }
});

test("the consent update belongs to the account opening the answer", () => {
  assert.throws(() => verifyConversion(good.slice(0, -1), [], capture));
  assert.throws(() => verifyConversion([...good, event(sync.event, "previous")], [], capture));
});

test("a missing or duplicate outcome, another member or a split anonymous session fails", () => {
  for (const step of good) {
    assert.throws(() => verifyConversion(good.filter(e => e !== step), [], capture));
  }
  for (const step of [view, click, signup, open]) assert.throws(() => verifyConversion([...good, step], [], capture));
  for (const change of [
    [0, event("$pageview", "visitor", { surface: "site", $pathname: "/" })],
    [0, event("$pageview", "visitor", { surface: "site", $pathname: "/pilot", status: "signed_out" })],
    [1, event(click.event, "previous")],
    [2, event("$identify", "member", { $anon_distinct_id: "previous" })],
    [3, event(signup.event, "member", { auth_provider: "sso" })],
    [5, event(open.event, "previous")],
  ]) assert.throws(() => verifyConversion(good.with(...change), [], capture));
});

test("a file, account detail or recording in any event fails without printing the value", () => {
  const trap = "private-design.step";
  for (const extra of [event("other", "member", { filename: trap }), event("$snapshot", "member"),
    { ...open, $set: { value: trap } }]) {
    assert.throws(() => verifyConversion([...good, extra], [trap], capture), error => !error.message.includes(trap));
  }
});

test("the browser collector reads the SDK request bodies and rejects unreadable input", () => {
  const plain = Buffer.from(JSON.stringify(good));
  for (const payload of [plain, gzipSync(plain), Buffer.from(JSON.stringify({ batch: good })),
    Buffer.from(new URLSearchParams({ data: plain.toString("base64") }).toString())]) {
    assert.deepEqual(decodeEvents(payload), good);
  }
  assert.deepEqual(decodeEvents(Buffer.from(JSON.stringify(open))), [open]);
  for (const bad of [null, Buffer.alloc(0), Buffer.from("not JSON"), Buffer.from("{}")]) {
    assert.throws(() => decodeEvents(bad));
  }
});

test("late delivery cannot turn an unopened or unrelated result into an answer", () => {
  const early = { ...open, timestamp: new Date(999).toISOString() };
  assert.throws(() => verifyConversion(good.with(5, early), [], capture));
  assert.throws(() => verifyConversion([...good, event("$identify", "other", { $anon_distinct_id: "visitor" })], [], capture));
  for (const bad of ["https://example.invalid/", undefined]) {
    assert.throws(() => verifyConversion(good.with(1, event(click.event, "visitor", { $current_url: bad })), [], capture));
  }
  assert.throws(() => verifyConversion(good, [], { ...capture, focusedAt: 0 }));
});
