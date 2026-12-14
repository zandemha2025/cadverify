import assert from "node:assert/strict";
import test from "node:test";
import { forwardExchange, redirectOnly } from "./account-landing.mjs";

test("the exchange reads one isolated response and only the browser can accept its session", async () => {
  const seen = [];
  const original = {};
  const response = {
    status: () => 200,
    headers: () => ({ "cache-control": "private, no-store", "set-cookie": "dash_session=fixture; Path=/; HttpOnly" }),
    json: async () => { seen.push("body"); return { redirect: "/app" }; },
  };
  const isolated = {
    async fetch(req, options) {
      assert.equal(req, original);
      assert.deepEqual([options.maxRetries, options.maxRedirects], [0, 0]);
      assert(options.timeout > 0 && options.timeout <= 30000);
      seen.push("server");
      return response;
    },
    async dispose() { seen.push("disposed"); },
  };
  const route = {
    request: () => original,
    fetch: () => assert.fail("Browser cookie jar would be updated before delivery"),
    async fulfill(options) {
      assert.deepEqual(Object.keys(options), ["response"]);
      assert.equal(options.response, response);
      seen.push("delivered");
    },
  };
  await forwardExchange(route, r => {
    assert.deepEqual(r, { status: 200, noStore: true, redirectOnly: true, validCookies: true });
    seen.push("checked");
  }, { newContext: async () => isolated });
  assert.deepEqual(seen, ["server", "body", "checked", "delivered", "disposed"]);
});

test("a missing session on success or a cookie on replay invalidates the receipt", async () => {
  for (const [status, cookie, valid] of [
    [200, "", false],
    [200, "dash_session=fixture; Path=/", false],
    [400, "dash_session=fixture; Path=/; HttpOnly", false],
    [400, "", true],
  ]) {
    const response = { status: () => status, headers: () => ({ "set-cookie": cookie }), json: async () => ({}) };
    let disposed = false;
    const isolated = { fetch: async () => response, dispose: async () => { disposed = true; } };
    const route = { request: () => ({}), fulfill: async () => { throw new Error("navigation cancelled"); } };
    let receipt;
    await assert.rejects(forwardExchange(route, r => { receipt = r; }, { newContext: async () => isolated }), /navigation cancelled/);
    assert.equal(receipt.validCookies, valid);
    assert(!JSON.stringify(receipt).includes("fixture"));
    assert(disposed);
  }
});

test("no secret or extra key may hide behind a valid sign-in destination", () => {
  assert(redirectOnly({redirect: "/app"}));
  for (const value of [{}, {redirect: "/app", secret: "placeholder"}, {redirect: "//other.example"},
    {redirect: "/verify", key: null}, {redirect: "/app?next=other"}]) assert(!redirectOnly(value));
});
