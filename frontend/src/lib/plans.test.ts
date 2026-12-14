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
    assert.deepEqual(await getSignupLimits(), { work: null, personal: null, phoneRequired: null });
    assert.deepEqual(await getPlans(), FALLBACK_PLANS);
  }
});

test("signup uses the published check limit for each tier, including zero", async (t) => {
  let free: unknown;
  t.mock.method(globalThis, "fetch", async () => Response.json({ free }));
  free = { work_checks: 1, personal_checks: 0 };
  assert.deepEqual(await getSignupLimits(), { work: 1, personal: 0, phoneRequired: null });
  free = { work_checks: 8 };
  assert.deepEqual(await getSignupLimits(), { work: 8, personal: null, phoneRequired: null });
  free = { work_checks: "15", personal_checks: -3 };
  assert.deepEqual(await getSignupLimits(), { work: null, personal: null, phoneRequired: null });
});

test("the allowance tells visitors about phone verification before submitting an address", async (t) => {
  const { freeCheckLimits, tierHint } = await import("../components/v4/moments/email-tier.ts");
  let flag: unknown;
  t.mock.method(globalThis, "fetch", async () => Response.json({
    free: { work_checks: 4, personal_checks: 2, phone_verification_required: flag },
  }));
  for (flag of [true, false, undefined, "false", 0]) {
    const limits = await getSignupLimits();
    const hints = [freeCheckLimits(limits), tierHint("", limits).text, tierHint("planner@factory.example", limits).text];
    for (const hint of hints) {
      if (flag === false) assert.doesNotMatch(hint, /phone/i);
      else if (flag === true) assert.match(hint, /verify your phone/i);
      else assert.match(hint, /phone verification may apply/i);
    }
  }
});
