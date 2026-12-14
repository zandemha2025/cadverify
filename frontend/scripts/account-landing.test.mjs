import assert from "node:assert/strict";
import test from "node:test";
import { forwardExchange, redirectOnly } from "./account-landing.mjs";

test("the exchange proof reads the real reply once, before the page can navigate", async () => {
  const seen = [];
  const response = {
    status: () => 200,
    headers: () => ({ "cache-control": "private, no-store" }),
    json: async () => { seen.push("body"); return { redirect: "/app" }; },
  };
  const route = {
    async fetch(options) {
      assert.deepEqual([options.maxRetries, options.maxRedirects], [0, 0]);
      assert(options.timeout > 0 && options.timeout <= 30000);
      seen.push("server");
      return response;
    },
    async fulfill(options) {
      assert.deepEqual(Object.keys(options), ["response"]);
      assert.equal(options.response, response);
      seen.push("delivered");
    },
  };
  await forwardExchange(route, r => {
    assert.deepEqual(r, { status: 200, noStore: true, redirectOnly: true });
    seen.push("checked");
  });
  assert.deepEqual(seen, ["server", "body", "checked", "delivered"]);
});

test("no secret or extra key may hide behind a valid sign-in destination", () => {
  assert(redirectOnly({redirect: "/app"}));
  for (const value of [{}, {redirect: "/app", secret: "placeholder"}, {redirect: "//other.example"},
    {redirect: "/verify", key: null}, {redirect: "/app?next=other"}]) assert(!redirectOnly(value));
});
