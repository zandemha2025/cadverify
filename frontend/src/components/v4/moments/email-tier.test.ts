import { test } from "node:test";
import assert from "node:assert/strict";
import { emailTier, freeCheckLimits, offersFreeChecks, tierHint } from "./email-tier.ts";

test("work and personal domains", () => {
  assert.equal(emailTier("austin@acme-aero.com"), "work");
  assert.equal(emailTier("someone@gmail.com"), "personal");
  assert.equal(emailTier("Some.One+x@GMAIL.COM"), "personal");
  assert.equal(emailTier("me@icloud.com."), "personal");
  assert.equal(emailTier("me@sub.gmail.com"), "work");
});

test("not an address yet", () => {
  for (const v of ["", "austin", "austin@", "austin@acme", "a b@acme.com", "@acme.com"]) assert.equal(emailTier(v), null, v);
});

test("the limit follows each email and explains that free checks don’t reset", () => {
  const free = { work: 15, personal: 3 };
  assert.deepEqual(tierHint("a@acme-aero.com", free), { tone: "ok", chip: "Up to 15 free checks", text: "Work email. Free checks don’t reset." });
  assert.deepEqual(tierHint("a@gmail.com", free), { tone: "warn", chip: "Up to 3 free checks", text: "Personal email. Free checks don’t reset." });
  assert.deepEqual(tierHint("a", { work: 20, personal: 5 }), { tone: "unk", chip: "Free to start", text: "Up to 20 free checks per work email or 5 per personal email. Free checks don’t reset." });
});

test("signup gives no number for an unconfirmed allowance", () => {
  const unknown = { work: null, personal: null };
  for (const email of ["", "job@factory.example", "job@gmail.com"]) {
    const { chip, text, tone } = tierHint(email, unknown);
    assert.equal(tone, "unk");
    assert.doesNotMatch(chip + text, /\d|free|undefined|null/i);
    assert.match(text, /workspace/i);
  }
});

test("signup distinguishes a single check from a disabled tier", () => {
  const limits = { work: 1, personal: 0 };
  assert.equal(tierHint("job@factory.example", limits).chip, "Up to 1 free check");
  assert.equal(tierHint("job@gmail.com", limits).chip, "No free checks");
  assert.match(freeCheckLimits(limits), /1 free check per work email only/);
  assert.doesNotMatch(tierHint("", { work: 0, personal: 0 }).chip, /free to start/i);
  assert.doesNotMatch(freeCheckLimits({ work: 0, personal: 0 }), /reset/i);
  assert.doesNotMatch(tierHint("me@gmail.com", limits).text, /reset/i);
  assert.match(freeCheckLimits(limits), /Free checks don’t reset/);
  assert.match(freeCheckLimits({ work: 0, personal: 1 }), /1 free check per personal email only/);
});

test("free-check offers follow the entered email or both tiers before entry", () => {
  assert.equal(offersFreeChecks({ work: 15, personal: 3 }), true);
  for (const personal of [null, 0]) {
    const limits = { work: 1, personal };
    assert.equal(offersFreeChecks(limits), false);
    assert.equal(offersFreeChecks(limits, "work"), true);
    assert.equal(offersFreeChecks(limits, "personal"), false);
  }
});
