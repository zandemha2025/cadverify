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
        if (specifier === "@/lib/session-cookie") return next(new URL("../../../../lib/session-cookie.ts", import.meta.url).href, context);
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
      for (const cookie of [
        "dash_session=fresh; dash_session=stale",
        "dash_session=stale; lang=en; dash_session=fresh",
        "dash_session=; dash_session=fresh",
      ]) {
        const response = await GET(new Request(request, { headers: { cookie } }));
        assert.equal(response.status, 409);
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.equal(response.headers.has("location"), false);
        assert.equal(response.headers.has("set-cookie"), false);
        const message = await response.text();
        assert.match(message, /clear (?:your )?site data/i);
        assert.doesNotMatch(message, /fresh|stale|elsewhere/);
      }
      const same = await GET(new Request(request, { headers: {
        cookie: "dash_session=fresh; prev_dash_session=stale; dash_session=fresh",
      } }));
      assert.equal(same.headers.get("location"), destination);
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
