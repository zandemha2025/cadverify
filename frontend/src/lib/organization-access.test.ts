import assert from "node:assert/strict";
import test from "node:test";

import { parseOrganizationAccess } from "./organization-access.ts";

test("parses one exact active organization", () => {
  assert.deepEqual(
    parseOrganizationAccess({
      active_org_id: "org-a",
      organizations: [
        { org_id: "org-a", name: "Acme", org_role: "member", is_active: true },
        { org_id: "org-b", name: "Beta", org_role: "viewer", is_active: false },
      ],
    }),
    {
      activeOrgId: "org-a",
      organizations: [
        { orgId: "org-a", orgName: "Acme", role: "member", isActive: true },
        { orgId: "org-b", orgName: "Beta", role: "viewer", isActive: false },
      ],
    },
  );
});

test("keeps a valid no-organization account distinct from unavailable data", () => {
  assert.deepEqual(parseOrganizationAccess({ active_org_id: null, organizations: [] }), {
    activeOrgId: null,
    organizations: [],
  });
});

test("upload mode comes only from the authenticated top-level workspace response", () => {
  const group = {
    active_org_id: "shop",
    organizations: [{ org_id: "shop", name: "Werkstatt", org_role: "member", is_active: true, upload_mode: "standard" }],
  };
  for (const upload_mode of ["controlled", "paused", "standard"]) {
    assert.equal(parseOrganizationAccess({ ...group, upload_mode })?.uploadMode, upload_mode);
  }
  for (const upload_mode of [undefined, "pending", "", false, null, ["standard"]]) {
    const result = parseOrganizationAccess({ ...group, upload_mode });
    assert.equal(result?.activeOrgId, "shop");
    assert.equal(result?.uploadMode, undefined);
  }
});

test("uses the single server-marked active membership when the pointer is null", () => {
  assert.equal(
    parseOrganizationAccess({
      active_org_id: null,
      organizations: [
        { org_id: "org-a", name: "Acme", org_role: "admin", is_active: true },
      ],
    })?.activeOrgId,
    "org-a",
  );
});

test("fails closed on malformed or contradictory organization state", () => {
  const invalid = [
    null,
    {},
    { active_org_id: "", organizations: [] },
    { active_org_id: "   ", organizations: [] },
    { active_org_id: "missing", organizations: [] },
    {
      active_org_id: "org-a",
      organizations: [
        { org_id: "org-a", name: "Acme", org_role: "owner", is_active: true },
      ],
    },
    {
      active_org_id: "org-a",
      organizations: [
        { org_id: "org-a", name: "Acme", org_role: "admin", is_active: false },
        { org_id: "org-b", name: "Beta", org_role: "admin", is_active: true },
      ],
    },
    {
      active_org_id: null,
      organizations: [
        { org_id: "org-a", name: "Acme", org_role: "admin", is_active: true },
        { org_id: "org-b", name: "Beta", org_role: "admin", is_active: true },
      ],
    },
  ];
  for (const value of invalid) assert.equal(parseOrganizationAccess(value), null);
});

test("classic Verify checks account access separately from organization membership", () => {
  const group = {
    active_org_id: "shop", upload_mode: "standard",
    organizations: [{ org_id: "shop", name: "Plant", org_role: "admin", is_active: true }],
  };
  for (const account_can_write of [true, false, null, "false", undefined]) {
    const parsed = parseOrganizationAccess({ ...group, account_can_write });
    assert.equal(parsed?.accountCanWrite, typeof account_can_write === "boolean" ? account_can_write : undefined);
    assert.equal(parsed?.organizations[0].role, "admin");
  }
});
