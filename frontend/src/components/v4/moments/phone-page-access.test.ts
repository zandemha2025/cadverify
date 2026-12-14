import assert from "node:assert/strict";
import { test } from "node:test";
import { phonePageAccess } from "./phone-page-access.ts";

test("the phone page checks current SMS availability even if Home offered verification", () => {
  const required = { phone_verification_required: true };
  assert.equal(phonePageAccess({ ...required, phone_verification_available: true }), "phone");
  assert.equal(phonePageAccess({ ...required, phone_verification_available: false }), "phone-unavailable");
});

test("unknown phone status never opens the form or advances a waiting part", () => {
  for (const reply of [
    null,
    {},
    { phone_verification_required: "false" },
    { phone_verification_required: true },
    { phone_verification_required: true, phone_verification_available: "false" },
  ]) {
    assert.equal(phonePageAccess(reply), "failed");
  }
});

test("an account that needs no phone check can resume even when SMS is down", () => {
  assert.equal(phonePageAccess({ phone_verification_required: false, phone_verification_available: false }), "ready");
  assert.equal(phonePageAccess({ phone_verification_required: false }), "ready");
});
