import { test } from "node:test";
import assert from "node:assert/strict";

const { outOfChecksCopy, plainRefusal } = await import("./out-of-checks-copy.ts");

const plans = {
  free: { work_checks: 15, personal_checks: 3, catalog_parts: 50 },
  pro: { checkout_available: true, monthly_checks: 50, price: { unit_amount: 4900, currency: "usd", interval: "month" } },
};

test("Pro shows its price and monthly checks from the plans, and the refused file is kept", () => {
  assert.deepEqual(outOfChecksCopy(plans, true, "goblet.step"), {
    price: "$49 / month",
    monthly: "50 checks every month",
    kept: "No check was used for goblet.step. This browser can reopen it for up to 2 hours in the same account and workspace. After upgrading, review the file and choose “Check it” to send it.",
  });
});

test("a waiting file never promises an automatic upload", () => {
  const name = "محور-例-" + "ø".repeat(150) + ".stl";
  const text = outOfChecksCopy(plans, true, name).kept;
  assert.ok(text?.includes(name));
  assert.match(text, /review the file.*Check it/i);
  assert.doesNotMatch(text, /automatic|as soon as|checks itself/i);
});

test("while the plans load nothing is guessed; with no price published it says checkout shows it", () => {
  assert.deepEqual(outOfChecksCopy(null, false, null), { price: "…", monthly: "…", kept: null });
  const noPrice = { ...plans, pro: { ...plans.pro, price: null } };
  assert.equal(outOfChecksCopy(noPrice, true, null).price, "Price shown at checkout");
  assert.equal(outOfChecksCopy(noPrice, true, null).monthly, "50 checks every month");
});

test("the refusal reads in plain words", () => {
  assert.equal(plainRefusal("Verification allowance used up. Your 3 free checks are used or in progress."), "Your 3 free checks are used or in progress.");
  assert.equal(plainRefusal(undefined), undefined);
});
