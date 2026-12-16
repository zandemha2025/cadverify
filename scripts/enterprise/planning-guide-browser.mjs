import assert from "node:assert/strict";
import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(async ({ p, txt, by, req, view, rec, link, button, clickFor, noClip, section }) => {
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
  await by(p, "Target per pair · USD").fill("");
  const unbudgeted = await trial("Run scenario");
  await guide.getByText("The total is $280.80. No target entered.", { exact: true }).waitFor();
  const option = unbudgeted.report.sector.options[0];
  rec(
    "A known total stays visible without a target",
    option.total_cents === 28080 && option.over_target_cents === null &&
      option.fee_ceiling_cents === null && (await guide.getByRole("button", { name: /fee limit/ }).count()) === 0,
  );
  await show(guide, "known-total");
  await button(p, "Reset assumptions").click();
  await button(p, "Discard changes").click();
  await button(p, "Try the $79.20 fee limit").waitFor();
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

  await p.goto("/app/decisions/planning?new=tooling");
  await button(p, "Preview simulation").waitFor();
  const firstSize = {
    title: "Fixture · طلب تجريبي", style: "Track", season: "Winter", market: "EU", size: "S",
    revision: "1", intent: "trial", left_id: "sole-l", right_id: "sole-r", left_mesh: "cad-l",
    right_mesh: "cad-r", fixture: "F", site: "plant", run_day: 4, serial: "100", tool_revision: "1",
    tool_site: "warehouse", rated: 500, counter: 30, reserved: 10, quantity: 60, paired_yield_percent: 90,
    shift_min: 540, committed_min: 90, minutes_per_start: 2, setup_min_per_size: 15,
    action: "refurbish", stop_min: 120, available_cycles: 360, process: "inspection_fixture",
  };
  for (const [key, value] of Object.entries(firstSize)) {
    const field = p.locator("#plan-start-" + key);
    if (["intent", "action", "process"].includes(key)) await field.selectOption(value);
    else await field.fill(String(value));
  }
  const first = await trial("Preview simulation");
  assert.equal(first.report.sector.cycles, 67);
  await button(p, "Add size").click();
  await by(p, "Size").fill("M");
  await by(p, "Usable pairs").fill("120");
  assert.ok(await button(p, "Save scenario").isDisabled());
  await button(p, "Add alternative").click();
  await p.getByRole("combobox", { name: "Alternative", exact: true }).selectOption("replace");
  await by(p, "Stopped minutes").fill("0");
  await by(p, "Available cycles").fill("500");
  const preview = await trial("Run scenario");
  const { starts, cycles, options } = preview.report.sector;
  assert.deepEqual(starts, { S: 67, M: 134 });
  assert.equal(cycles, 201);
  assert.deepEqual(preview.inputs.tooling.uses, first.inputs.tooling.uses);
  assert.deepEqual(options.map((o) => [o.action, o.required_min, o.short_min, o.total_cents, o.plan]), [
    ["refurbish", 552, 102, null, "hold"],
    ["replace", 432, 0, null, "hold"],
  ]);
  const cards = p.locator(".plan-choice").filter({ hasText: "min required" });
  await cards.nth(1).getByText("Cost unknown", { exact: true }).waitFor();
  rec(
    "Two sizes need 201 starts and both unpriced options stay on hold",
    preview.report.status === "hold" && (await cards.count()) === 2 &&
      (await cards.getByText("Cost unknown", { exact: true }).count()) === 2 &&
      (await cards.getByText("No target entered.", { exact: true }).count()) === 2,
  );
  await noClip(p, 320, "rtl");
  await show(cards.first(), "two-sizes-320");
  await noClip(p, 1280);
  await show(cards.first(), "two-sizes-1280");
  const saved = await clickFor(p, "Save scenario", "/planning/scenarios", 201);
  const version = p.getByRole("heading", { name: "Saved version 1", exact: true });
  await version.waitFor();
  await p.reload();
  await version.waitFor();
  const read = await req(p, "planning/scenarios/" + saved.id);
  const replay = await clickFor(p, "Replay version 1", "/planning/scenarios/" + saved.id + "/replay");
  await txt(p, "Inputs and outputs match this saved version.").waitFor();
  assert.equal(read.status, 200);
  assert.deepEqual(read.data.inputs, preview.inputs);
  assert.deepEqual(read.data.report.sector.options, options);
  rec(
    "Reopening preserves the quantities and unknown costs without adding any part matches",
    replay.matches && !replay.stale && replay.replayed_sha256 === preview.result_sha256 &&
      read.data.input_sha256 === preview.input_sha256 && read.data.result_sha256 === preview.result_sha256 &&
      read.data.release_authorized === false,
  );
});
