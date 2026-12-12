import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(async ({ p, txt, by, view, rec, link, button, clickFor, noClip, section }) => {
  p.setDefaultTimeout(7500);
  const start = async (name) => {
    await p.goto("/app/decisions/planning");
    await link(p, name).click();
    await button(p, "Run scenario").waitFor();
    return p.getByRole("region", { name: "Guided comparison" });
  };
  const trial = async (name) => clickFor(p, name, "/planning/preview");
  const show = async (node, name) => {
    await node.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await view(p, name);
  };
  const guide = await start("Try spare parts");
  await view(p, "starter");
  const receive = by(p, "Receipt day");
  await receive.fill("9");
  let unblock;
  const delay = new Promise((release) => {
    unblock = release;
  });
  await p.route(
    "**/planning/preview*",
    async (route) => {
      await delay;
      await route.continue();
    },
    { times: 1 },
  );
  const request = p.waitForRequest((r) => new URL(r.url()).pathname.endsWith("/planning/preview"));
  const roll = trial("Run scenario");
  await request;
  const frozen = await receive.isDisabled();
  if (!frozen) {
    await receive.fill("8");
    await view(p, "while-preview");
  }
  unblock();
  await roll;
  await txt(p, "Previous result").waitFor({ state: "hidden" });
  if (!frozen) await view(p, "after-preview");
  rec("A delayed preview cannot overwrite later edits", frozen || (await receive.inputValue()) === "8");
  rec("A buyer can practice without supplier contacts", await guide.isVisible());
  await p.reload();
  await txt(p, "A one-piece shortage starts on day 10.").waitFor();
  const earlier = await trial("Move the receipt to day 9");
  rec(
    "Earlier receipt removes the temporary shortage without inventing a price",
    earlier.report.sector.first_shortage === null && earlier.report.sector.simulated_delta_cents === null,
  );
  const totals = await trial("Match total minutes");
  rec(
    "Totals fit but overlapping resources block job two",
    Object.values(totals.report.sector.overload_min).every((n) => n === 0) &&
      totals.report.sector.capacity.unbooked.length > 0,
  );
  await txt(p, "The totals fit, but the inspection window closes too early for job 2.").waitFor();
  await show(guide, "capacity-hold");
  const extended = await trial("Keep stations open through minute 360");
  rec(
    "Wider simultaneous windows let both jobs finish",
    extended.report.sector.capacity.unbooked.length === 0,
  );
  const quote = await trial("Try $7.25 per piece");
  rec(
    "A modeled saving does not authorize anything",
    quote.report.sector.simulated_delta_cents === 1250 && quote.report.status === "hold" && quote.synthetic,
  );
  await show(guide, "modeled-price");
  const unknown = await trial("Clear the assumed price");
  rec(
    "No price preserves the limit without a false saving",
    unknown.report.sector.break_even_each_cents === 850 &&
      unknown.report.sector.simulated_delta_cents === null,
  );
  await by(p, "Pieces on hand").fill("0");
  rec("Unrun manual changes cannot be lost to a preset", await button(p, "Try $7.25 per piece").isDisabled());
  await section(p, "Job durations").click();
  await by(p, "Job 2 · mill minutes").fill("210");
  await trial("Run scenario");
  rec(
    "Manual capacity can change the next what-if",
    await button(p, "Keep stations open through minute 390").isVisible(),
  );
  await start("Try footwear tooling");
  await show(guide, "fixture-start");
  await section(p, "How the example works").click();
  await guide.getByText(/Round up each size/).waitFor();
  await section(p, "How the example works").click();
  await section(p, "Tool life and alternatives").click();
  await by(p, "Refurbish additional freight · USD").fill("10");
  const shipped = await trial("Run scenario");
  await button(p, "Try the $69.20 fee limit").waitFor();
  rec(
    "Only freight reduces this fee ceiling",
    shipped.report.sector.options[0].fee_ceiling_cents === 6920 &&
      shipped.report.sector.options[1].fee_ceiling_cents === 7920,
  );
  await show(guide, "freight-10");
  await section(p, "Tool life and alternatives").click();
  await by(p, "Refurbish additional freight · USD").fill("");
  const pending = await trial("Run scenario");
  await txt(p, "Cost stays unknown until the fee and all separate charges have values.").waitFor();
  rec(
    "Blank freight is unknown",
    pending.report.sector.options[0].total_cents === null &&
      (await guide.getByRole("button", { name: /fee limit/ }).count()) === 0,
  );
  await show(guide, "freight-missing");
  await button(p, "Reset assumptions").click();
  await button(p, "Discard changes").click();
  const shift = await trial("Test a 642-minute shift");
  rec(
    "Time alone does not close a cost gap",
    shift.report.sector.options[0].short_min === 0 &&
      shift.report.sector.options[0].over_target_cents === 1080,
  );
  const limit = await trial("Try the $79.20 fee limit");
  rec(
    "Price and time permit internal review only",
    limit.report.sector.options[0].plan === "review" &&
      limit.report.sector.options[0].total_cents === 27000 &&
      limit.report.denied_actions.includes("release"),
  );
  await show(guide, "fixture-at-limit");
  const lost = await trial("Test 80% paired yield");
  rec(
    "A yield shock changes starts, time and fee",
    lost.report.sector.cycles === 225 &&
      lost.report.sector.options[0].short_min === 48 &&
      lost.report.sector.options[0].fee_ceiling_cents === 6000,
  );
  await button(p, "Try the $60.00 fee limit").waitFor();
  await show(guide, "yield-change");
  const cleared = await trial("Clear the refurbish fee");
  rec("Unknown fee leaves cost unknown", cleared.report.sector.options[0].total_cents === null);
  for (const [width, dir] of [
    [320, "rtl"],
    [390, "ltr"],
    [1280, "ltr"],
  ]) {
    await noClip(p, width, dir);
    await show(guide, "guide-" + width);
  }
});
