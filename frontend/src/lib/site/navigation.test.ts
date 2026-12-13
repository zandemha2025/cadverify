import { test } from "node:test";
import assert from "node:assert/strict";

const { SITE_NAV, SIGNUP_HREF, signupHref } = await import("./navigation.ts");

test("Visitors can create an account and keep their destination", () => {
  assert.equal(SIGNUP_HREF, "/signup");
  assert.equal(signupHref(), "/signup");
  assert.equal(signupHref("/app/many?new=1"), "/signup?next=%2Fapp%2Fmany%3Fnew%3D1");
});

test("primary navigation answers the four questions people ask before starting", () => {
  assert.deepEqual(SITE_NAV.map(({ label, href }) => [label, href]), [
    ["Platform", "/platform"],
    ["Teams", "/teams"],
    ["Security", "/security"],
    ["Company", "/company"],
  ]);
});
