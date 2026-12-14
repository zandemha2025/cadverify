import { test } from "node:test";
import assert from "node:assert/strict";
import { emailTier, tierHint } from "./email-tier.ts";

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

test("the limit follows each email and includes earlier checks", () => {
  const free = { work: 15, personal: 3 };
  assert.deepEqual(tierHint("a@acme-aero.com", free), { tone: "ok", chip: "Up to 15 free checks", text: "Work email. Previous checks count." });
  assert.deepEqual(tierHint("a@gmail.com", free), { tone: "warn", chip: "Up to 3 free checks", text: "Personal email. Previous checks count." });
  assert.deepEqual(tierHint("a", { work: 20, personal: 5 }), { tone: "unk", chip: "Free to start", text: "Up to 20 free checks per work email or 5 per personal email. Previous checks count." });
});
