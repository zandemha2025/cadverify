import assert from "node:assert/strict";
import test from "node:test";

import { challengeSiteKey, passwordAccess, publicPasswordSignupEnabled, siteSignupMethod } from "./public-signup.ts";

test("signup UI accepts the same explicit truthy values as the API", () => {
  for (const value of ["1", "true", "TRUE", "yes", "on"]) {
    assert.equal(publicPasswordSignupEnabled(value, "dev"), true);
  }
});

test("signup defaults open only for local builds and fails closed on unknown values", () => {
  assert.equal(publicPasswordSignupEnabled(undefined, "dev"), true);
  assert.equal(publicPasswordSignupEnabled(undefined, "release-sha"), false);
  assert.equal(publicPasswordSignupEnabled("false", "dev"), false);
  assert.equal(publicPasswordSignupEnabled("unexpected", "dev"), false);
});

test("closed password access wins over an open registration flag on every entry page", () => {
  for (const AUTH_MODE of ["oidc", "saml", "google", "unknown", "", "  ", undefined]) {
    const env = { AUTH_MODE, RELEASE: "deployed", PUBLIC_PASSWORD_SIGNUP_ENABLED: "1" };
    assert.deepEqual(passwordAccess(env), { signIn: false, signUp: false });
    assert.deepEqual(passwordAccess({ ...env, PASSWORD_LOGIN_ENABLED: "yes" }), { signIn: true, signUp: true });
  }
  for (const AUTH_MODE of ["password", "hybrid"]) {
    const env = { AUTH_MODE, RELEASE: "deployed", PUBLIC_PASSWORD_SIGNUP_ENABLED: "1" };
    assert.deepEqual(passwordAccess(env), { signIn: true, signUp: true });
    assert.deepEqual(passwordAccess({ ...env, PUBLIC_PASSWORD_SIGNUP_ENABLED: "0" }), { signIn: true, signUp: false });
    assert.deepEqual(passwordAccess({ ...env, PASSWORD_LOGIN_ENABLED: "0" }), { signIn: false, signUp: false });
  }
  assert.equal(passwordAccess({ PUBLIC_PASSWORD_SIGNUP_ENABLED: "" }).signUp, false);
  assert.deepEqual(passwordAccess({}), { signIn: true, signUp: true });
  assert.deepEqual(passwordAccess({ RELEASE: "production" }), { signIn: false, signUp: false });
  assert.deepEqual(passwordAccess({ RELEASE: " test ", AUTH_MODE: "" }), { signIn: true, signUp: true });
});

test("marketing signup follows enabled authentication methods", () => {
  assert.equal(siteSignupMethod("", true), "password");
  assert.equal(siteSignupMethod("turnstile-key", true), "magic");
  assert.equal(siteSignupMethod("turnstile-key", false), "magic");
  assert.equal(siteSignupMethod("", false), "managed");
});

test("login and registration accept the same nonempty challenge site key", () => {
  assert.equal(challengeSiteKey(undefined, " public "), "public");
  assert.equal(challengeSiteKey("configured", undefined), "configured");
  assert.equal(challengeSiteKey("   ", "public"), "public");
  assert.equal(challengeSiteKey("configured", "public"), "configured");
  assert.equal(challengeSiteKey(undefined, "   "), "");
});

test("a released pilot form accepts the shared public widget key and still requires a valid key", async () => {
  const { pilotSettings } = await import("./public-signup.ts");
  const key = "1x00000000000000000000AA";
  assert.deepEqual(pilotSettings("production", " ", key), { turnstileSiteKey: key });
  assert.deepEqual(pilotSettings("production", key, "other"), { turnstileSiteKey: key });
  assert.deepEqual(pilotSettings("test", undefined, undefined), { turnstileSiteKey: null });
  assert.equal(pilotSettings("production", "", ""), null);
  assert.equal(pilotSettings("production", "too-short", key), null);
  assert.equal(pilotSettings("release-id", undefined, "invalid value"), null);
});

function pilotFields() {
  const data = new FormData();
  data.set("email", "  planner@example.test  ");
  data.set("company", "Factory");
  data.set("workflow", "Sourcing");
  data.set("what", " Could we review a fixture? ");
  return data;
}

test("a lost pilot response reuses its receipt only for the same business details", async () => {
  const { pilotSubmission } = await import("./public-signup.ts");
  const data = pilotFields();
  const first = pilotSubmission(data, null);
  assert.ok(first);
  assert.deepEqual(first, {
    requestId: first.requestId, email: "planner@example.test", company: "Factory",
    what: "Sourcing: Could we review a fixture?",
  });
  assert.match(first.requestId, /^[0-9a-f-]{36}$/);
  data.set("what", "Could we review a fixture?");
  data.set("turnstileToken", "renewed");
  assert.deepEqual(pilotSubmission(data, first), first);
  for (const [name, value] of [
    ["email", "updated@example.test"], ["company", "Workshop"],
    ["workflow", "Shop owners"], ["what", "製造工程の確認はできますか？"],
  ]) {
    const edited = pilotFields();
    edited.set(name, value);
    const next = pilotSubmission(edited, first);
    assert.ok(next);
    assert.notEqual(next.requestId, first.requestId, name);
    assert.deepEqual(pilotSubmission(edited, next), next);
  }
});

test("the workflow label cannot substitute for an empty question", async () => {
  const { pilotSubmission } = await import("./public-signup.ts");
  for (const field of ["what", "company", "workflow", "email"]) {
    const data = pilotFields();
    data.set(field, " \n ");
    assert.equal(pilotSubmission(data, null), null);
  }
});

test("a hidden autofill value cannot create or confirm a pilot receipt", async () => {
  const { pilotSubmission } = await import("./public-signup.ts");
  const data = pilotFields();
  const first = pilotSubmission(data, null);
  assert.ok(first);
  for (const url of ["https://factory.example", " ", "工場.example"]) {
    data.set("website", url);
    assert.equal(pilotSubmission(data, null), null);
    assert.equal(pilotSubmission(data, first), null);
  }
  data.set("website", "");
  assert.equal(pilotSubmission(data, first), first);
});
