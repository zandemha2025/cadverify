import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

for (const [v4, verify, destination] of [
  [true, true, "/app"],
  [true, false, "/app"],
  [false, true, "/verify"],
  [false, false, "/history"],
] as const) {
  test(`provider sign-in with v4=${v4} and verify=${verify} leads only to ${destination}`, async () => {
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        if (specifier === "@/lib/auth-landing") {
          return next(new URL(`../../../../lib/auth-landing.ts?v4=${v4}&verify=${verify}`, import.meta.url).href, context);
        }
        if (specifier === "./ui-v4-flag.ts") return next(`data:text/javascript,export const UI_V4=${v4}`, context);
        if (specifier === "./verify-flag.ts") return next(`data:text/javascript,export const VERIFY_UI=${verify}`, context);
        return next(specifier, context);
      },
    });
    try {
      const { GET } = await import(`./route.ts?v4=${v4}&verify=${verify}`);
      const request = new Request(
        "https://web.example/login/complete?next=//elsewhere.example&redirect=/settings/developer",
        { headers: { "x-forwarded-host": "elsewhere.example", cookie: "dash_session=fixture" } },
      );
      const response = await GET(request);
      assert.equal(response.status, 303);
      assert.equal(response.headers.get("location"), destination);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.has("set-cookie"), false);
      assert.equal(await response.text(), "");
    } finally {
      hooks.deregister();
    }
  });
}
