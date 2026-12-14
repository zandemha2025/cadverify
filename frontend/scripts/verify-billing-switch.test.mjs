import assert from "node:assert/strict";
import test from "node:test";
import { requestBillingLink } from "../src/lib/billing.ts";
import { workspaceBinding } from "../src/lib/workspace-binding.ts";
import { billingConflict } from "./verify-billing-switch.mjs";

test("a marked billing conflict stops the workspace, an ordinary refusal stays on billing", async () => {
  for (const kind of ["portal", "checkout"]) for (const marked of [false, true]) {
    let lockouts = 0, attempts = 0;
    const workspace = workspaceBinding(() => lockouts++, async (path, init) => {
      attempts++;
      assert.equal(path, "/api/proxy/billing/" + kind);
      assert.equal(init.headers.get("x-scalecad-account-id"), "17");
      assert.equal(init.headers.get("x-scalecad-workspace-id"), "fixture");
      const { json, ...options } = billingConflict(kind, marked);
      return Response.json(json, options);
    });
    assert(workspace.bind(17, "fixture"));
    const result = await requestBillingLink(kind, 17, "app", workspace.required);
    assert.equal(result.kind, "changed");
    assert.equal(attempts, 1);
    assert.equal(lockouts, marked ? 1 : 0);
    assert.equal(workspace.identity() === null, marked);
  }
});
