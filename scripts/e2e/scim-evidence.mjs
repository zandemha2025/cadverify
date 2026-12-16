import assert from "node:assert/strict";

const stages = ["service discovery", "provision user", "filter user by userName", "group mover to member", "deactivate user"];

export function verifyDirectoryReport(scim) {
  if (scim.status === "SKIPPED") {
    assert(/Requires CADVERIFY_SCIM_TOKEN/.test(scim.boundary || "") && scim.providers?.length === 0,
      "A skipped SCIM run must identify the missing key and have no provider results");
    return;
  }
  assert(scim.status === "PASS" && scim.mode === "simulated-directory" && scim.vendorCertified === false,
    "The directory simulation cannot establish vendor certification");
  assert(scim.providers?.length === 2 && scim.failed?.length === 0, "Expected two successful directory simulations");
  for (const provider of ["Okta-sim", "Entra-sim"]) {
    const run = scim.providers.find(row => row.provider === provider);
    assert(run?.status === "PASS" && run.steps?.length === stages.length && run.failed?.length === 0 &&
      stages.every((stage, i) => run.steps[i]?.name === provider + ": " + stage && run.steps[i]?.status === "PASS"),
      provider + " needs a successful, complete lifecycle");
  }
}
