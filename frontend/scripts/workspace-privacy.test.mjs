import assert from "node:assert/strict";
import test from "node:test";
import { assertAccount, expectStatus } from "./workspace-privacy.mjs";

test("a different signed-in account fails even if it has an empty workspace", async () => {
  const page = { getByRole: () => ({ getAttribute: async () => "Account: someone@example.test, Team, Admin" }) };
  await assertAccount(page, "someone@example.test");
  await assert.rejects(assertAccount(page, "some@example.test"), error => !error.message.includes("@"));
  await assert.rejects(assertAccount(page, "someone@example.t"), error => !error.message.includes("@"));
});

test("refusal does not wait for a subsequent request the application skips", async () => {
  const answer = { status: () => 403 };
  const following = new Promise(() => {});
  await assert.rejects(Promise.race([
    Promise.all([expectStatus(Promise.resolve(answer)), following]),
    new Promise(resolve => setImmediate(resolve)),
  ]), { code: "ERR_ASSERTION" });
  assert.equal(await expectStatus(Promise.resolve(answer), 403), answer);
});
