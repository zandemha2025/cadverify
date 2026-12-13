import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { RB2B_SCRIPT, rb2bAllowed } from "./rb2b.ts";
import { effectiveChoices } from "./privacy-choices.ts";

test("RB2B requires consent and a public production URL without private URL material", () => {
  assert.equal(rb2bAllowed("scalecad.ai", "/platform", "", "", true), true);
  for (const [host, path, search, hash, consent] of [
    ["scalecad.ai", "/platform", "", "", false],
    ["localhost", "/platform", "", "", true],
    ["preview.scalecad.ai", "/platform", "", "", true],
    ["scalecad.ai", "/platform", "?email=private", "", true],
    ["scalecad.ai", "/platform", "", "#private", true],
    ["scalecad.ai", "/app/phone", "", "", true],
    ["scalecad.ai", "/s/abc", "", "", true],
    ["scalecad.ai", "/login", "", "", true],
    ["scalecad.ai", "/pricing", "", "", true],
    ["scalecad.ai", "/signup", "", "", true],
    ["scalecad.ai", "/verify", "", "", true],
    ["scalecad.ai", "/reset-password", "?token=private", "", true],
    ["scalecad.ai", "/", "?token=private", "", true],
    ["scalecad.ai", "/", "", "#private", true],
  ] as const) assert.equal(rb2bAllowed(host, path, search, hash, consent), false);
});

test("the supplied loader asynchronously inserts the exact account script once", () => {
  const scripts: Array<{ async?: boolean; src?: string }> = [];
  const first = { parentNode: { insertBefore: (script: object) => scripts.push(script) } };
  const context = { window: { location: { pathname: "/platform" } }, document: { createElement: () => ({}), getElementsByTagName: () => [first] } };
  runInNewContext(RB2B_SCRIPT, context);
  runInNewContext(RB2B_SCRIPT, context);
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].async, true);
  assert.equal(scripts[0].src, "https://ddwl4m2hdecbv.cloudfront.net/b/E63P0HY01JOW/E63P0HY01JOW.js.gz");
});

test("a delayed loader cannot start on the upload page after navigation", () => {
  const context = {
    window: { location: { pathname: "/" } },
    document: { createElement: () => assert.fail("unexpected script on the upload page") },
  };
  runInNewContext(RB2B_SCRIPT, context);
  assert.equal("reb2b" in context.window, false);
});

test("the upload homepage never permits visitor identification, including verification links", () => {
  const query = "?verifyge=true&ec_b2b=" + "a".repeat(32);
  for (const [path, search, hash] of [
    ["/", "", ""], ["/", query, ""], ["/signup", query, ""], ["/platform", query, ""],
    ["/", query + "&email=private", ""], ["/", query, "#private"],
    ["/", "?verifyge=true&ec_b2b=private", ""],
  ]) assert.equal(rb2bAllowed("scalecad.ai", path, search, hash, true), false, path + search + hash);
});

test("a visitor can opt in on a public information page and withdraw, with Do Not Track taking precedence", () => {
  const choices = { analytics: false, recordings: false, visitors: true };
  for (const [saved, dnt, allowed] of [
    [null, false, false], [choices, false, true], [choices, true, false],
    [{ ...choices, visitors: false }, false, false],
  ] as const) {
    const consent = effectiveChoices(saved, dnt).visitors;
    assert.equal(rb2bAllowed("scalecad.ai", "/method", "", "", consent), allowed);
    assert.equal(rb2bAllowed("scalecad.ai", "/", "", "", consent), false);
  }
});
