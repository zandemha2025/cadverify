import assert from "node:assert/strict";
import test from "node:test";
import { FALLBACK_PLANS } from "./billing.ts";
import { getPlans, getSignupLimits } from "./plans.ts";

test("a failed lookup keeps billing defaults out of signup", async (t) => {
  let reply: () => Promise<Response>;
  t.mock.method(globalThis, "fetch", () => reply());
  for (reply of [
    async () => { throw new Error("timed out"); },
    async () => new Response(null, { status: 503 }),
    async () => new Response("not JSON"),
    async () => Response.json({}),
  ]) {
    assert.deepEqual(await getSignupLimits(), { work: null, personal: null });
    assert.deepEqual(await getPlans(), FALLBACK_PLANS);
  }
});

test("signup uses the published check limit for each tier, including zero", async (t) => {
  let free: unknown;
  t.mock.method(globalThis, "fetch", async () => Response.json({ free }));
  free = { work_checks: 1, personal_checks: 0 };
  assert.deepEqual(await getSignupLimits(), { work: 1, personal: 0 });
  free = { work_checks: 8 };
  assert.deepEqual(await getSignupLimits(), { work: 8, personal: null });
  free = { work_checks: "15", personal_checks: -3 };
  assert.deepEqual(await getSignupLimits(), { work: null, personal: null });
});
