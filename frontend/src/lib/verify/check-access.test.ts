import assert from "node:assert/strict";
import test from "node:test";
import { verifyCheckAccess } from "./check-access.ts";

const smsBlocked = { phone_verification_required: true, phone_verification_available: false };
const smsReady = { ...smsBlocked, phone_verification_available: true };
const exempt = { phone_verification_required: false, phone_verification_available: false };

test("workspace restrictions take precedence over a phone challenge, even when usage is missing", () => {
  for (const mode of ["controlled", "paused"] as const) {
    for (const reply of [undefined, null, smsReady, smsBlocked, exempt]) {
      assert.equal(verifyCheckAccess(mode, "admin", reply, true), mode);
    }
  }
  assert.equal(verifyCheckAccess(undefined, "admin", exempt), "failed");
  assert.equal(verifyCheckAccess("standard", undefined, exempt), "failed");
  assert.equal(verifyCheckAccess("standard", "viewer", smsReady), "viewer");
});

test("a phone prompt needs an explicit requirement and a working text service", () => {
  const check = (value: unknown, challenge = false) => verifyCheckAccess("standard", "member", value, challenge);
  assert.equal(check(undefined), "pending");
  for (const incomplete of [null, {}, "true", { phone_verification_required: true },
    { ...smsReady, phone_verification_available: "false" }]) {
    assert.equal(check(incomplete), "failed");
  }
  assert.equal(check(smsBlocked), "phone-unavailable");
  assert.equal(check(smsReady), "phone");
  assert.equal(check(exempt, true), "phone-unavailable");
  assert.equal(check({ ...exempt, phone_verification_available: true }, true), "phone");
});

test("an exempt account can recheck a part with no allowance left or an unlimited plan", () => {
  for (const plan of [{ remaining: 0 }, { remaining: null, unlimited: true }]) {
    assert.equal(verifyCheckAccess("standard", "member", { ...exempt, ...plan }), "ready");
  }
});
