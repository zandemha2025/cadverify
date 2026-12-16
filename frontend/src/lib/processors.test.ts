import { test } from "node:test";
import assert from "node:assert/strict";
import { allowDestinations, allowForSession } from "./processors.ts";
import { trackingFreePath } from "./privacy-choices.ts";

test("restricted deployments suppress nonessential processors even when settings conflict", () => {
  assert.equal(allowDestinations({}), true);
  for (const mode of ["true", "yes", "ON", "1", "unknown"]) {
    assert.equal(allowDestinations({ ENTERPRISE_RESTRICTED: mode, ENTERPRISE_PROCESSORS: "on" }), false);
  }
  for (const mode of ["0", "false", "no", "off", "?", ""]) {
    assert.equal(allowDestinations({ ENTERPRISE_PROCESSORS: mode }), false);
  }
});
test("signed sessions wait for a positive policy, including during mixed deployments", () => {
  assert(!allowForSession(false, true, true));
  assert(!allowForSession(true, true, undefined));
  assert(!allowForSession(true, true, false));
  assert(allowForSession(true, true, true));
  assert(allowForSession(true, false, undefined));
  assert(trackingFreePath("/app/decisions"));
  assert(trackingFreePath("/app/decisions/sourcing"));
  assert(!trackingFreePath("/app/decisions-demo"));
});
