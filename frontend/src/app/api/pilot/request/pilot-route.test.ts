import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mock, test } from "node:test";

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "next/server") return next("next/server.js", context);
    if (specifier === "server-only") return next("data:text/javascript,", context);
    if (specifier.startsWith("@/lib/") || specifier === "./auth-proxy-ip") {
      const name = specifier.split("/").at(-1);
      return next(new URL(`../../../../lib/${name}.ts`, import.meta.url).href, context);
    }
    return next(specifier, context);
  },
});
const pilot = await import("./route.ts");
hooks.deregister();

test("malformed intake never contacts the service or implies a pilot was recorded", async () => {
  const backend = mock.method(globalThis, "fetch", async () => Response.json({ status: "received" }));
  try {
    for (const body of ["null", "[]", "{", "false", "{}"]) {
      const response = await pilot.POST(new Request("http://localhost/api/pilot/request", {
        method: "POST", headers: { "content-type": "application/json" }, body,
      }));
      assert.equal(response.status, 400);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.doesNotMatch(await response.text(), /received|receipt/);
    }
    assert.equal(backend.mock.callCount(), 0);
  } finally {
    backend.mock.restore();
  }
});
