import { approvedUse } from "./approved-use.mjs";
import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(async (workspace) => {
  const { p, rec, team, acc, open, req, view, noClip, button } = workspace;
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
  const change = async (expected_version, incident_hold, mode = "standard") => {
    const r = await req(p, "tenant-controls/profile", "PUT", {
      command_id: crypto.randomUUID(),
      expected_version,
      profile: { legal_owner_id: acc.id, incident_hold, mode },
    });
    console.log("change", r.status);
    rec("Policy update " + (expected_version + 1), r.status === 200 && r.data.version === expected_version + 1);
  };
  const { approved } = await approvedUse(workspace);
  const record = "/app/decisions?usage=" + approved.id;
  const picker = p.locator('input[aria-label="Check a part (top bar file picker)"]');
  const handle = p.locator(".desk-record-head h1");
  const paused = p.getByRole("heading", { name: "Uploads paused" });
  const refresh = () => p.evaluate(() => window.dispatchEvent(new Event("proofshape:usage-changed")));
  const membership = "**/api/proxy/orgs";
  await p.goto(record);
  await picker.waitFor({ state: "attached" });
  await p.locator(".desk-geometry[data-render=ready] canvas").waitFor();
  await button(p, "Original CAD").waitFor();
  // The mobile toggle exists at both widths. A desktop role lookup excludes it even before access changes.
  const drawingToggle = p.locator(".desk-show-drawing");
  rec("A generated drawing and its saved decision are open",
    (await handle.innerText()).includes(approved.design.part_number) && (await drawingToggle.count()) === 1);
  await view(p, "before-restriction");
  const viewerDocument = await colleague.locator("html").elementHandle();
  const viewerPolicy = () => colleague.locator("html").getAttribute("data-processors");
  const allowed = await viewerPolicy();
  await change(0, false, "restricted");
  const [refreshed] = await Promise.all([
    colleague.waitForResponse((r) => new URL(r.url()).pathname === "/api/proxy/orgs"),
    colleague.evaluate(() => window.dispatchEvent(new Event("proofshape:usage-changed"))),
  ]);
  await colleague.locator('html[data-processors="off"]').waitFor({ state: "attached" });
  rec("An open viewer tab stops optional tools on a restricted membership refresh",
    allowed === "on" && refreshed.ok() && (await refreshed.json()).nonessential_processors === false &&
      (await viewerPolicy()) === "off" && (await viewerDocument.evaluate((html) => html === document.documentElement)),
  );
  await viewerDocument.dispose();
  await refresh();
  await p.locator(".desk-geometry").waitFor({ state: "detached" });
  await button(p, "History").click();
  await p.getByRole("heading", { name: "Revision history" }).waitFor();
  const tabs = p.getByRole("navigation", { name: "Decisions", exact: true });
  rec("Controlled access keeps the decision history but removes geometry and original CAD",
    (await req(p, "orgs")).data.upload_mode === "controlled" &&
      (await req(p, "usages/" + approved.id + "/history")).status === 200 &&
      (await handle.innerText()).includes(approved.design.part_number) &&
      (await button(p, "Original CAD").count()) === 0 && (await drawingToggle.count()) === 0 &&
      (await p.locator(".desk-geometry").count()) === 0 &&
      (await picker.count()) === 0 && (await tabs.locator("a").count()) === 3 &&
      (await tabs.getByRole("link", { name: "Planning" }).count()) === 0,
  );
  await view(p, "controlled-history");

  await change(1, true, "restricted");
  await p.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await paused.waitFor();
  const controls = p.getByRole("link", { name: "Organization controls" });
  await controls.waitFor();
  const closed = async () => (await paused.isVisible()) && !(await handle.count()) &&
    !(await p.locator(".desk-geometry, input[type=file], main.desk").count());
  rec("A pause closes the open decision on return to the tab",
    (await closed()) && new URL(p.url()).searchParams.get("usage") === approved.id &&
      (await req(p, "usages/" + approved.id)).status === 409,
  );
  await view(p, "paused-open-record");
  await p.route(membership, (route) => route.fulfill({ status: 503, json: {} }));
  await refresh();
  await controls.waitFor({ state: "detached" });
  const sent = p.getByRole("link", { name: "Sent requests", exact: true });
  rec("A simulated membership outage cannot reopen a paused decision", (await closed()) && !(await sent.count()));
  await p.unroute(membership);
  await refresh();
  await sent.click();
  await p.getByRole("heading", { name: "No sent requests", exact: true }).waitFor();
  rec("A paused buyer can check sent requests without opening an inbox or a new release",
    new URL(p.url()).pathname === "/app/decisions/sourcing" && (await tabs.locator("a").count()) === 2 &&
      (await p.getByRole("navigation", { name: "Supplier workspace" }).count()) === 0 &&
      (await p.locator("main input, main form").count()) === 0,
  );
  await view(p, "paused-buyer");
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
  await controls.scrollIntoViewIfNeeded();
  await view(p, "paused-owner-320");
  await controls.click();
  await p.getByRole("heading", { name: "Organization controls" }).waitFor();
  rec("The paused owner opens organization controls at 320 pixels",
    new URL(p.url()).pathname === "/app/decisions/controls" && (await req(p, "tenant-controls")).status === 200);
  await p.setViewportSize({ width: 1280, height: 900 });
  const owner = await req(p, "orgs");
  rec("The paused owner can administer the policy", owner.status === 200 && owner.data.account_can_write === true);
  await p.route(membership, (route) => route.fulfill({ json: { ...owner.data, account_can_write: false } }));
  await refresh();
  await p.getByRole("heading", { name: "Administrator access required" }).waitFor();
  rec("A simulated read-only refresh closes open administrator controls",
    !(await p.locator(".control-center, main input, main form").count()) && !(await tabs.count()),
  );
  await view(p, "read-only-controls");
  await p.unroute(membership);
  await change(2, false);
  await flag(p, "on", "Resolved hold restores standard account eligibility");
  await p.locator('input[aria-label="Check a part (top bar file picker)"]').waitFor({ state: "attached" });
  rec("Ending the pause restores the normal picker", (await req(p, "orgs")).data.upload_mode === "standard");
});
