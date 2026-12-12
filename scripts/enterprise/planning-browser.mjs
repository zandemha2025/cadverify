import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(async ({ p, rec, team, open, button, by, link, txt, view, clickFor, section, noClip }) => {
  p.setDefaultTimeout(7000);
  const planning = "/app/decisions/planning";
  const loadLibrary = async () => {
    await p.goto(planning);
    await link(p, "Try spare parts").waitFor();
  };
  const roll = async () => {
    const result = await clickFor(p, "Run scenario", "/planning/preview");
    await p.locator(".plan-report:visible").waitFor();
    await p.getByText("Previous result", { exact: true }).waitFor({ state: "hidden" });
    return result;
  };
  const measure = (label) => p.locator('[data-metric="' + label + '"] strong').first();
  const metric = async (label, want) => {
    await measure(label).waitFor();
    const value = await measure(label).innerText();
    if (value !== want) console.log(label, value, "wanted", want);
    rec(label + " = " + want, value === want);
  };
  await loadLibrary();
  await view(p, "library");
  await link(p, "Try spare parts").click();
  await metric("First shortage", "Day 10");
  await metric("Mill shortfall", "120 min");
  await metric("Break-even price", "$8.50 per piece");
  await metric("Estimated difference", "—");
  await view(p, "spares");
  await section(p, "Capacity and cost").click();
  await by(p, "Mill free minutes").fill("360");
  await by(p, "Assumed unit price · USD").fill("7.25");
  rec("unrun changes cannot be saved", await button(p, "Save scenario").isDisabled());
  const cheaper = await roll();
  await metric("Estimated difference", "$12.50");
  await metric("Mill shortfall", "0 min");
  rec(
    "modeled difference never booked",
    cheaper.report.sector.realized_savings == null && cheaper.report.sector.timeline[1].gap === 1,
  );
  await by(p, "Receipt day").fill("9");
  await roll();
  await metric("First shortage", "—");
  await button(p, "Schedule").click();
  await txt(p, "Shared resources · portfolio").waitFor();
  await section(p, "Shared schedule").click();
  await by(p, "Workstation window 1 end").fill("330");
  const later = await roll();
  rec(
    "a simultaneous resource conflict loses the second job",
    later.report.portfolio.booked_count === 1 && later.report.portfolio.unbooked.some((j) => j.id === "order-2"),
  );
  await p.getByText(/order-2 no longer fits/).waitFor();
  await view(p, "delay");
  await button(p, "Finance").click();
  await p.getByText(/Finance reconciliation/).waitFor();
  await p.getByRole("combobox", { name: "Group by" }).selectOption("site");
  rec(
    "two sites, one legal parent",
    later.report.portfolio.exposure.site.spend.hhi === 0.52 && later.report.portfolio.exposure.parent.spend.hhi === 1,
  );
  await p.getByRole("combobox", { name: "Measure" }).selectOption("capacity");
  await view(p, "exposure");
  await section(p, "Exception owner").click();
  await by(p, "Track an exception").check();
  for (const [name, v] of Object.entries({
    id: "EX-01",
    owner: "Scheduler",
    reason: "Maintenance hold",
    action: "Assess another site",
    escalation: "Plant lead",
    due_day: "2",
  }))
    await p.locator('[name="' + name + '"]').fill(v);
  const final = await roll();
  await by(p, "Scenario name").fill("Site X · schedule test");
  let saved = await clickFor(p, "Save scenario", "/planning/scenarios", 201);
  await txt(p, "Saved version 1").waitFor();
  rec(
    "snapshot tied to exact result",
    saved.result_sha256 === final.result_sha256 && saved.input_sha256 === final.input_sha256,
  );
  const first = await clickFor(p, "Replay version 1", "/replay");
  rec("replay matches", first.matches && !first.stale);
  await view(p, "replayed");
  await by(p, "Pieces on hand").fill("7");
  await roll();
  const rev = await clickFor(p, "Save new version", "/revisions", 201);
  rec("new version and digest", rev.version === 2 && rev.input_sha256 !== saved.input_sha256);
  await txt(p, "Saved version 2").waitFor();
  await link(p, "Previous version").click();
  await txt(p, "Saved version 1").waitFor();
  rec("historical snapshot preserved", (await clickFor(p, "Replay version 1", "/replay")).matches);
  const peer = await open(team.outside);
  await peer.goto(p.url());
  await peer.locator(".desk [role=alert]").waitFor();
  rec("Other company cannot see this scenario", !(await peer.locator(".desk").innerText()).includes("Site X"));
  await loadLibrary();
  await button(p, "Exceptions").click();
  await p.getByText(/Maintenance hold/).waitFor();
  await view(p, "exception");
  await loadLibrary();
  await link(p, "Try footwear tooling").click();
  await metric("Starts needed", "201 cycles");
  await metric("Free time", "390 min");
  await metric("Refurbish shortfall", "162 min");
  await metric("Refurbish over target", "$10.80");
  await view(p, "tooling");
  await by(p, "Shift minutes").fill("642");
  await section(p, "Tool life").click();
  await by(p, "Refurbish fee · USD").fill("79.20");
  const feasible = await roll();
  await metric("Refurbish shortfall", "0 min");
  await metric("Refurbish over target", "$0.00");
  rec(
    "recovered option remains a review",
    feasible.report.status === "review" && feasible.report.sector.options[0].plan === "review",
  );
  await view(p, "review-only");
  await by(p, "Paired yield (%)").fill("");
  const missingYield = await roll();
  await metric("Starts needed", "—");
  rec("unknown yield abstains", missingYield.report.status === "hold");
  await by(p, "Paired yield (%)").fill("90");
  await section(p, "Facility, transfer").click();
  await p.getByRole("combobox", { name: /MRSL.*result/ }).selectOption("fail");
  const held = await roll();
  rec(
    "changing only manufacturing evidence blocks",
    held.report.status === "hold" && held.report.blockers.some((b) => /MRSL|chemistry|evidence/i.test(b.message)),
  );
  await view(p, "failed-chemistry");
  await button(p, "Reset assumptions").click();
  await button(p, "Discard changes").click();
  await metric("Refurbish shortfall", "162 min");
  await button(p, "Edit all inputs").click();
  const editor = p.locator("textarea.plan-json");
  const scenario = JSON.parse(await editor.inputValue());
  const reference = scenario.tooling.uses;
  scenario.tooling.uses = Array.from({ length: 100 }, (_, i) => ({
    ...reference[i % reference.length],
    id: "S-" + i,
    style: "Fixture " + Math.floor(i / reference.length),
  }));
  await editor.fill(JSON.stringify(scenario));
  const hundred = await roll();
  rec("100 distinct tool uses retained", hundred.report.sector.use_count === 100);
  await section(p, "Styles, sizes").click();
  rec(
    "100 tool uses in result",
    (await p.locator("details").filter({ hasText: "Styles, sizes" }).locator("li").count()) === 100,
  );
  await section(p, "Styles, sizes").click();
  for (const width of [1440, 1280, 768, 390, 320]) {
    await noClip(p, width);
    if (width <= 900) {
      await button(p, "Assumptions").click();
      await noClip(p, width);
      await button(p, "Results").click();
    }
    await noClip(p, width, "rtl");
    await noClip(p, width);
    await p.locator(".plan-report").scrollIntoViewIfNeeded();
    await view(p, "plan-" + width);
  }
  await by(p, "Scenario name").fill("Hundred tool uses");
  await clickFor(p, "Save scenario", "/planning/scenarios", 201);
  await txt(p, "Saved version 1").waitFor();
  await p.reload();
  await txt(p, "Saved version 1").waitFor();
  const hundredReplay = await clickFor(p, "Replay version 1", "/replay");
  rec(
    "100 uses replayed identically after reload",
    hundredReplay.matches && hundredReplay.report.sector.use_count === 100,
  );
});
