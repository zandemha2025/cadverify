import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

for (const [v4, verify, home] of [
  [true, true, "/app"],
  [true, false, "/app"],
  [false, true, "/verify"],
  [false, false, "/history"],
] as const) {
  test(`sign-in opens ${home} with v4=${v4} and verify=${verify}, including after a code`, async () => {
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        if (specifier === "./ui-v4-flag.ts") return next(`data:text/javascript,export const UI_V4=${v4}`, context);
        if (specifier === "./verify-flag.ts") return next(`data:text/javascript,export const VERIFY_UI=${verify}`, context);
        return next(specifier, context);
      },
    });
    try {
      const { AUTH_HOME, authLanding } = await import(`./auth-landing.ts?v4=${v4}&verify=${verify}`);
      const invite = "/orgs/accept?token=fixture&next=%2Fapp%2Fmany%2Fx";
      const cases = [
        [null, home], ["", home], ["/verify", home],
        ["/verify/", home === "/verify" ? "/verify/" : home],
        ["/verify?focus=part", home === "/verify" ? "/verify?focus=part" : home],
        ["//elsewhere.example/", home], ["/.//elsewhere.example", home],
        [invite, invite], ["/settings/security#sessions", "/settings/security#sessions"],
      ] as const;
      assert.equal(AUTH_HOME, home);
      assert.equal(authLanding(), home);
      for (const [requested, target] of cases) {
        assert.equal(authLanding(requested), target);
        assert.equal(authLanding(requested, true), `/login/two-step?next=${encodeURIComponent(target)}`);
      }
    } finally {
      hooks.deregister();
    }
  });
}
