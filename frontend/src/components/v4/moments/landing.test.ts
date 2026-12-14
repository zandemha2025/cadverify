import { test } from "node:test";
import assert from "node:assert/strict";

import { v4Landing, V4_HOME } from "./landing.ts";
import { safeLocalPath } from "../../../lib/safe-return-path.ts";

test("today's default landing becomes Home; other server paths stay", () => {
  assert.equal(V4_HOME, "/app");
  assert.equal(v4Landing("/verify"), "/app");
  assert.equal(v4Landing("/verify?x=1"), "/app");
  assert.equal(v4Landing("/app/account"), "/app/account");
  assert.equal(v4Landing("/verifyx"), "/verifyx");
});

test("new accounts open the workspace or their requested local page", () => {
  const destination = (next: string | null) => v4Landing(safeLocalPath(next, V4_HOME));
  assert.equal(destination(null), "/app");
  assert.equal(destination("//invalid.example"), "/app");
  assert.equal(destination("/app/many?new=1"), "/app/many?new=1");
  assert.equal(destination("/app/phone?next=%2Fapp"), "/app/phone?next=%2Fapp");
});
