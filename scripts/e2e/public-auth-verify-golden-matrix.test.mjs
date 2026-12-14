import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { assertPublicDocument, publicRoutes, watchPublicFiles } from "./public-site-journey.mjs";
import { requirements } from "./human-sim-journey-coverage.mjs";

const source = await readFile(
  new URL("./public-auth-verify-golden-matrix.mjs", import.meta.url),
  "utf8",
);

test("the public journey still covers the API reference directly and through the docs shortcut", () => {
  const page = {
    path: "/api-reference",
    heading: "API reference",
    text: "API reference · POST /api/v1/validate/cost",
    links: ["/signup", "/security"],
  };
  for (const route of ["/api-reference", "/docs"]) {
    assert(publicRoutes.includes(route));
    assertPublicDocument(route, page);
    assert.throws(() => assertPublicDocument(route, { ...page, path: "/developers" }), /wrong page/);
    assert.throws(() => assertPublicDocument(route, { ...page, text: "API reference" }), /missing/);
  }
  for (const path of ["/developers", "/pricing", "/sample", "/plans"]) {
    assert(!publicRoutes.includes(path));
    assert(!requirements.some((item) => item.id === "public." + path.slice(1)));
  }
  for (const path of ["/method", "/pilot", "/contact", "/pilot-report", "/api-reference", "/docs"]) {
    assert(requirements.some((item) => item.id === "public." + path.slice(1)), path);
  }
});

test("public pages reject old sales and sample links, including hidden links and obsolete docs targets", () => {
  const page = {
    path: "/",
    heading: "See what it takes to make your part.",
    text: "See what it takes to make your part. Estimate cost. Create account Watch demo",
    links: ["/login", "/signup"],
  };
  assertPublicDocument("/", page);
  assert.throws(() => assertPublicDocument("/", { ...page, heading: "Can you make it?" }), /heading/);
  for (const path of ["/pricing", "/plans", "/developers", "/sample", "/sample/", "/sample?type=part", "/docs"]) {
    assert.throws(() => assertPublicDocument("/", { ...page, links: [...page.links, path] }), /links to/);
  }
  for (const stale of ["View sample output", "Explore a sample", "Try a sample", "Compare plans", "Check my part", "Choose a file"]) {
    assert.throws(() => assertPublicDocument("/", { ...page, text: page.text + " " + stale }));
  }
  assert.throws(() => assertPublicDocument("/", { ...page, text: page.heading }), /missing/);
  assert.throws(() => assertPublicDocument("/", { ...page, text: page.text.replace("Watch demo", "") }), /missing/);
  for (const [access, label] of [["signed-in", "Open ScaleCAD"], ["managed", "Sign in"]]) {
    const state = { ...page, text: page.text.replace("Create account", label) };
    assertPublicDocument("/", state, access);
    assert.throws(() => assertPublicDocument("/", state), /missing Create account/);
  }
});

test("public entry permits account requests and stops watching before a signed upload", () => {
  const page = new EventEmitter();
  const request = (path, method = "POST", type = "application/json") => page.emit("request", {
    url: () => "http://localhost" + path, method: () => method, headers: () => ({ "content-type": type }),
    isNavigationRequest: () => method === "GET",
  });
  const finish = watchPublicFiles(page);
  request("/api/auth/signup");
  request("/api/auth/magic/start");
  request("/verify", "GET");
  finish();
  assert.equal(request("/api/proxy/validate"), false);
  assert.equal(page.emit("filechooser"), false);
  for (const attempt of [
    () => page.emit("filechooser"),
    () => request("/api/proxy/validate/cost?qty=1"),
    () => request("/api/proxy/direct-uploads/start"),
    () => request("/file", "PUT", "application/octet-stream"),
    () => request("/other", "POST", "multipart/form-data; boundary=isolated"),
    () => request("/onboarding", "GET"),
  ]) {
    const done = watchPublicFiles(page);
    attempt();
    assert.throws(done, /Unexpected file activity or onboarding/);
  }
});

test("AUTH-03 captures the rejected login before valid recovery and AUTH-05", () => {
  const knownError = source.indexOf("const knownError =");
  const auth03Capture = source.indexOf('captureStage("AUTH-03", "invalid-credentials"', knownError);
  const validPassword = source.indexOf('getByLabel("Password").fill(password)', auth03Capture);
  const auth05Capture = source.indexOf('this.shot("AUTH-05")', validPassword);

  assert.ok(knownError >= 0, "known-account rejection was not asserted");
  assert.ok(auth03Capture > knownError, "AUTH-03 was not captured after the visible rejection");
  assert.ok(validPassword > auth03Capture, "valid login happened before AUTH-03 capture");
  assert.ok(auth05Capture > validPassword, "AUTH-05 was not captured after valid recovery");
  assert.match(source, /screenshot: auth03VisualStep\.screenshot,\s*visualSteps: \[auth03VisualStep\]/);
  assert.match(source, /requiredVisible: \["Log in to ScaleCad", "Invalid email or password\."\]/);
});

test("public/auth report advertises the schema-v2 evidence envelope", () => {
  assert.match(source, /captureVisualStep/);
  assert.match(source, /releaseEvidence: \{ schemaVersion: 2, goldenPaths: this\.goldenPaths \}/);
});

test("only the signed-out AUTH-01 probe may use context.request", () => {
  const occurrences = [...source.matchAll(/context\.request/g)];
  const auth01 = source.indexOf('this.path("AUTH-01"');
  const auth02 = source.indexOf('this.path("AUTH-02"', auth01);

  assert.equal(occurrences.length, 1, "unexpected context.request traffic in public/auth runner");
  assert.ok(occurrences[0].index > auth01 && occurrences[0].index < auth02);
  assert.match(source.slice(auth01, auth02), /New cookie-free browser context/);
  assert.match(source.slice(auth01, auth02), /response\.status\(\) === 401/);
});

test("PUB-03 remains a genuinely public browser submission and retry", () => {
  const pub03 = source.indexOf('this.path("PUB-03"');
  const pub04 = source.indexOf('this.path("PUB-04"', pub03);
  assert.ok(pub03 >= 0 && pub04 > pub03, "PUB-03 block was not found");
  const block = source.slice(pub03, pub04);

  assert.match(block, /getByRole\("button", \{ name: "Send request" \}\)\.click\(\)/);
  assert.match(block, /this\.api\("\/api\/pilot\/request"/);
  assert.match(block, /pilot request returned \$\{response\.status\(\)\}/);
  assert.doesNotMatch(block, /context\.request|dash_session|["']authorization["']\s*:/i);
});
