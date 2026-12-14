import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("production checks never fall back to sign-in literals", () => {
  for (const file of ["live-capability-sweep.mjs", "live-production-capability-pass.mjs"]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    const hasFallback = /process\.env\.\w+_(?:EMAIL|PASS)\s*(?:\|\||\?\?)/.test(source);
    assert.equal(hasFallback, false, file);
  }
});

test("each test account needs both fields and reports only the missing key", async () => {
  const { liveAccount } = await import("./live-account.mjs");
  for (const name of ["PILOT", "PERSONAL", "WORK2"]) {
    const e = name + "_EMAIL", p = name + "_PASS";
    const email = "qa@example.invalid", pass = " test-only value ";
    const env = { [e]: email, [p]: pass };
    for (const value of [undefined, null, "", "    "]) {
      for (const key of [e, p]) {
        assert.throws(() => liveAccount(name, { ...env, [key]: value }), { message: "Set " + key + " before running live checks." });
      }
    }
    assert.deepEqual(liveAccount(name, env), { email, pass });
  }
});
