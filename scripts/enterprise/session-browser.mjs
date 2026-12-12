import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(async ({ p, rec, team, acc, open, req }) => {
  const other = await open(team.another),
    colleague = await open(team.viewer);
  const flag = async (page, expected, note, path = "/app") => {
    await page.goto(path);
    const value = await page.locator("html").getAttribute("data-processors");
    console.log(path, note, value);
    rec(note, value === expected);
  };
  const basePolicy = await req(p, "tenant-controls");
  rec("No prior profile for new owner", basePolicy.status === 200 && basePolicy.data.version === 0);
  await flag(p, "on", "Standard signed-in owner");
  await flag(colleague, "on", "Standard signed-in viewer");
  await flag(other, "on", "Independent organization active");
  await flag(p, "off", "Decisions stay untracked in standard organizations", "/app/decisions");
  const change = async (expected_version, incident_hold) => {
    const r = await req(p, "tenant-controls/profile", "PUT", {
      command_id: crypto.randomUUID(),
      expected_version,
      profile: { legal_owner_id: acc.id, incident_hold },
    });
    console.log("change", r.status);
    rec("Policy update " + (expected_version + 1), r.status === 200 && r.data.version === expected_version + 1);
  };
  await change(0, true);
  await flag(p, "off", "Incident hold blocks owner");
  await flag(colleague, "off", "Incident hold blocks viewer");
  await flag(other, "on", "Independent organization unchanged");
  await change(1, false);
  await flag(p, "on", "Resolved hold restores standard account eligibility");
});
