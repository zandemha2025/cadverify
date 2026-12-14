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

test("the first action opens an account or the workspace without a public upload", async () => {
  const { accountEntry } = await import("./navigation.ts");
  for (const password of [false, true]) for (const magic of [false, true]) {
    assert.deepEqual(accountEntry(true, password, magic, true), { label: "Open ScaleCAD", href: "/app" });
    assert.deepEqual(accountEntry(true, password, magic, false), { label: "Open ScaleCAD", href: "/verify" });
    assert.deepEqual(accountEntry(false, password, magic, true), password || magic
      ? { label: "Create account", href: "/signup" }
      : { label: "Sign in", href: "/login" });
  }
});
