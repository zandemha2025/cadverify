import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(async ({ p, rec, team, acc, open, req, view, noClip }) => {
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
  for (const tab of [p, colleague]) {
    await tab.getByRole("heading", { name: "Uploads paused" }).waitFor();
    rec(
      tab === p ? "Owner can reach controls without a file picker" : "Paused viewer has neither a picker nor admin controls",
      (await tab.locator('input[type="file"]').count()) === 0 &&
        (await tab.getByRole("link", { name: "Organization controls" }).count()) === (tab === p ? 1 : 0),
    );
  }
  await view(p, "paused-owner");
  await noClip(p, 320);
  const controls = p.getByRole("link", { name: "Organization controls" });
  await controls.scrollIntoViewIfNeeded();
  await view(p, "paused-owner-320");
  await controls.click();
  await p.getByRole("heading", { name: "Organization controls" }).waitFor();
  rec("The paused owner opens organization controls at 320 pixels",
    new URL(p.url()).pathname === "/app/decisions/controls" && (await req(p, "tenant-controls")).status === 200);
  await p.setViewportSize({ width: 1280, height: 900 });
  await change(1, false);
  await flag(p, "on", "Resolved hold restores standard account eligibility");
  await p.locator('input[aria-label="Check a part (top bar file picker)"]').waitFor({ state: "attached" });
  rec("Ending the pause restores the normal picker", (await req(p, "orgs")).data.upload_mode === "standard");
});
