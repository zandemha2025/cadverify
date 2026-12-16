import { readFileSync } from "node:fs";
import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(
  async ({ p, open, rec, req, button, txt, section, clickFor, view, noClip, by, zoom, captureViewport, team }) => {
    const home = "/app/decisions/planning";
    p.setDefaultTimeout(10000);
    const tab = async (name) => button(p, name).click();
    async function see(locator, name) {
      await locator.waitFor();
      await locator.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await view(p, name);
    }
    async function run(page = p) {
      const result = await clickFor(page, "Run scenario", "/planning/preview");
      await txt(page, "Previous result").waitFor({ state: "hidden" });
      return result.report.portfolio;
    }
    async function save(version) {
      const saved = await clickFor(
        p,
        version === 1 ? "Save scenario" : "Save new version",
        version === 1 ? "/planning/scenarios" : "/revisions",
        201,
      );
      await txt(p, "Saved version " + version).waitFor();
      rec(
        "Saved version " + version + " remains a simulation",
        saved.version === version &&
          saved.synthetic &&
          !saved.release_authorized &&
          saved.report.portfolio.realized_cents === null,
      );
      return saved;
    }
    const change = async (page, mode) => {
      const group = section(page, "Add or remove a shift or reservation");
      if (!(await group.evaluate((el) => el.parentElement.open))) await group.click();
      await page.getByRole("combobox", { name: "Calendar change" }).selectOption(mode);
      await page.getByRole("combobox", { name: "Calendar resource" }).selectOption("operator-0");
    };
    const interval = async (page, a, b) => {
      await by(page, "From minute").fill(String(a));
      await by(page, "Until minute").fill(String(b));
    };
    await p.goto(home + "?exercise=portfolio-100");
    await by(p, "Scenario name").fill("Plant trial · 场地 · وردية");
    const base = await save(1);
    const path = "planning/scenarios/" + base.id;
    const schedule = base.report.portfolio;
    const first = (report) => report.assignments.find((r) => r.id === "order-000");
    rec(
      "Baseline has 100 staffed jobs and USD 300 annual opportunity",
      schedule.booked_count === 100 &&
        schedule.conflicts === 0 &&
        first(schedule).start === 30 &&
        schedule.finance.opportunity_cents === 30000,
    );
    const stale = await open();
    await stale.goto(p.url());
    await txt(stale, "Saved version 1").waitFor();
    await change(stale, "reserve");
    await interval(stale, 30, 45);
    const other = await run(stale);
    rec("The competing reservation would start the job at minute 45", first(other).start === 45);
    await tab("Schedule");
    const operator = p
      .locator(".plan-report li")
      .filter({ has: txt(p, "operator-0") })
      .filter({ has: button(p, "Edit first shift") });
    await button(operator, "Edit first shift").click();
    const start = by(p, "Operator-0 window 1 start");
    await start.fill("31");
    rec(
      "A changed crew shift blocks save and hides the previous packet",
      (await button(p, "Save new version").isDisabled()) && (await button(p, "Review packet").count()) === 0,
    );
    const gap = await run();
    rec(
      "A reservation outside working hours blocks opportunity and capital",
      gap.conflicts === 1 &&
        gap.finance.opportunity_cents === null &&
        gap.annual_net_cents === null &&
        gap.reservation_conflicts[0].alternative_start === 31,
    );
    await tab("Schedule");
    await see(txt(p, "Outside staffed hours · minutes 0–30"), "off-shift");
    const held = await save(2);
    rec(
      "The independent shift edit leaves other resources alone",
      held.inputs.portfolio.calendars["mill-0"][0][0] === 0 &&
        held.inputs.portfolio.calendars["operator-0"][0][0] === 31,
    );
    await clickFor(stale, "Save new version", "/revisions", 409);
    await stale.getByRole("link", { name: "Open latest in a new tab" }).waitFor();
    const heldNow = (await req(stale, path)).data;
    rec(
      "Stale reservation cannot overwrite the saved crew calendar",
      heldNow.version === 2 &&
        heldNow.input_sha256 === held.input_sha256 &&
        heldNow.inputs.portfolio.commitments.length === 30,
    );
    await stale.close();
    await tab("Schedule");
    await tab("Edit reservation 3");
    await by(p, "operator-0 reservation 3 start").fill("31");
    await by(p, "operator-0 reservation 3 end").fill("61");
    const moved = await run();
    rec(
      "Moving only that booking restores annual opportunity",
      first(moved).start === 61 &&
        moved.conflicts === 0 &&
        moved.finance.opportunity_cents === 30000 &&
        moved.annual_net_cents === 20000,
    );
    await save(3);
    await change(p, "reserve");
    await interval(p, 60, 60);
    await tab("Run scenario");
    await p.getByText(/interval must end after it starts/).waitFor();
    rec("Invalid interval cannot be saved", await button(p, "Save new version").isDisabled());
    await interval(p, 60, 80);
    const overlap = await run();
    const collision = overlap.reservation_conflicts[0];
    rec(
      "One minute collision names both reservations and the next available minute",
      collision.reservation === 31 &&
        collision.reason === "Overlaps reservation 3" &&
        collision.blocked_start === 60 &&
        collision.blocked_end === 61 &&
        collision.alternative_start === 61 &&
        overlap.finance.opportunity_cents === null,
    );
    await tab("Schedule");
    const search = by(p, "Find resource");
    await search.fill("مصنع · 厂 " + "X".repeat(170));
    await txt(p, "0 of 30 resources · all conflicts stay visible").waitFor();
    rec(
      "An empty resource filter cannot hide a scheduling conflict",
      await button(p, "Edit reservation 31").isVisible(),
    );
    await tab("Show all resources");
    await search.fill("operator-0");
    await see(txt(p, "Overlaps reservation 3 · minutes 60–61"), "overlap");
    const collisionVersion = await save(4);
    await tab("Schedule");
    await tab("Edit reservation 31");
    await by(p, "operator-0 reservation 31 start").fill("61");
    await by(p, "operator-0 reservation 31 end").fill("81");
    const proposed = await run();
    rec(
      "The proposed slot actually fits and moves the job to minute 81",
      proposed.conflicts === 0 && first(proposed).start === 81 && proposed.booked_count === 100,
    );
    await change(p, "release");
    await p.getByRole("combobox", { name: "Interval to remove" }).selectOption("30");
    const clear = await run();
    rec(
      "Removing the duplicate restores the original reservation and 100 jobs",
      clear.conflicts === 0 && clear.booked_count === 100 && first(clear).start === 61,
    );
    await change(p, "shift");
    await interval(p, 20160, 20640);
    await run();
    await tab("Schedule");
    await p.getByRole("combobox", { name: "Week" }).selectOption("2");
    await search.fill("operator-0");
    await operator.getByText(/Day 15 · 00:00 – Day 15 · 08:00/).waitFor();
    await see(operator, "third-week");
    const corrected = await save(5);
    rec(
      "New week and booking removal survive another read",
      corrected.inputs.portfolio.calendars["operator-0"][14][0] === 20160 &&
        corrected.inputs.portfolio.commitments.length === 30,
    );
    await tab("Finance");
    const find = by(p, "Find order or posting");
    await find.fill("order-000");
    await section(p, "How order-000").click();
    const math = p.getByText(/118 × \$20.00 = \$2,360.00 baseline/);
    await see(math, "basis");
    rec(
      "USD 698.66 traces to accepted units and charges",
      (await math.innerText()).includes("$1,661.34 calculated cost gives $698.66") &&
        (await p.getByText(/Shared charges \$33.83 · weight 1 of 100/).isVisible()) &&
        (await p.getByText(/Baseline DEMO-BASE-1 · day 1 before action on day 6/).isVisible()),
    );
    await tab("Edit order-000");
    const reference = by(p, "order-000 · reference");
    await reference.fill("DEMO-order-001");
    await by(p, "order-000 · posted · USD").fill("1661.36");
    const duplicate = await run();
    rec(
      "Both holders of a duplicate reference are excluded",
      duplicate.order_ledger
        .filter((row) => row.reason && row.difference_cents === null)
        .map((row) => row.order)
        .join() === "order-000,order-001" && duplicate.simulated_benefit_cents === null,
    );
    await tab("Finance");
    await find.fill("");
    await by(p, "Only flagged orders").check();
    await see(txt(p, "2 of 100 postings"), "two-flagged");
    const mismatched = await save(6);
    rec(
      "Two fields change on just one order",
      mismatched.posting_trace.changes.map((c) => c.order + "/" + c.field).join() ===
        "order-000/posted_cents,order-000/reference",
    );
    await tab("Finance");
    await tab("Edit order-000");
    const long = "تصحيح · 工具 · " + "D".repeat(140);
    await reference.fill(long);
    const unmatched = await run();
    rec(
      "A new reference alone cannot cure a two cent error",
      unmatched.order_ledger[0].variance_cents === -2 &&
        unmatched.order_ledger.filter((row) => row.reason).length === 1 &&
        !unmatched.matched_postings,
    );
    await tab("Finance");
    await by(p, "Only flagged orders").check();
    await see(txt(p, "Difference exceeds one minor unit."), "misposting");
    await tab("Edit order-000");
    await reference.fill("DEMO-order-000");
    await by(p, "order-000 · posted · USD").fill("1661.34");
    const fixed = await run();
    rec(
      "Correction restores all 100 postings without changing the control or counting realized savings",
      fixed.matched_postings &&
        fixed.actual_cents === 37665383 &&
        fixed.simulated_benefit_cents === 16124617 &&
        fixed.realized_cents === null &&
        fixed.order_ledger[0].difference_cents === 69866,
    );
    const saved = await save(7);
    await tab("Finance");
    await section(p, "Posting changes").click();
    await see(txt(p, "$1,661.36 → $1,661.34"), "trace");
    await txt(p, "DEMO-order-001 → DEMO-order-000").waitFor();
    const [download] = await Promise.all([p.waitForEvent("download"), tab("Review packet")]);
    const packet = JSON.parse(readFileSync(await download.path(), "utf8"));
    rec(
      "Downloading the review exports version 7 and no authority",
      download.suggestedFilename().endsWith("-v7.json") &&
        packet.purpose === "Synthetic internal planning review only",
    );
    rec(
      "The packet ties corrections to the immutable posting versions",
      packet.posting_trace.from_input_sha256 === mismatched.input_sha256 &&
        packet.posting_trace.to_version === 7 &&
        packet.posting_trace.actor_id &&
        packet.input_sha256 === saved.input_sha256 &&
        packet.inputs.portfolio.ledger.expected_actual_cents === 37665383 &&
        !packet.release_authorized,
    );
    await by(p, "Only flagged orders").check();
    await txt(p, "0 of 100 postings").waitFor();
    await tab("Show all postings");
    await txt(p, "100 of 100 postings").waitFor();
    rec(
      "Clearing the empty flags filter restores the 100 lines",
      await button(p, "Edit order-099").isVisible(),
    );
    const zoomed = await zoom(2);
    await tab("Results");
    await txt(p, "$1,661.36 → $1,661.34").evaluate((el) => el.scrollIntoView({ block: "center" }));
    rec(
      "Corrected order fits at native 200 percent zoom",
      zoomed.after.width <= 640 &&
        (await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)),
    );
    const frame = await captureViewport(p, "trace-zoom");
    rec("The zoom frame contains the full posting viewport", frame.width === zoomed.before.width);
    await zoom(1);
    const mobile = await open(undefined, 320, 770);
    await mobile.goto(home + "?scenario=" + base.id + "&version=6");
    await txt(mobile, "Saved version 6").waitFor();
    await button(mobile, "Results").click();
    const earlier = mobile.getByRole("region", { name: "Scenario results" });
    await earlier.getByRole("heading", { name: "Saved result is out of date", exact: true }).waitFor();
    rec(
      "Version 6 retains the original calculation on hold without current posting controls",
      (await txt(earlier, mismatched.result_sha256).isVisible()) &&
        (await txt(earlier, "Historical calculation · on hold").isVisible()) &&
        (await button(mobile, "Finance").count()) === 0 &&
        (await button(mobile, "Review packet").count()) === 0,
    );
    await noClip(mobile, 320, "rtl");
    await view(mobile, "held-postings");
    await noClip(mobile, 390);
    rec(
      "Earlier posting figures cannot overwrite the corrected version",
      (await button(mobile, "Save new version").count()) === 0 &&
        (await button(mobile, "Edit order-000").count()) === 0,
    );
    await noClip(mobile, 1280);
    await mobile.goto(home + "?scenario=" + base.id);
    await txt(mobile, "Saved version 7").waitFor();
    await noClip(mobile, 320, "rtl");
    await button(mobile, "Results").click();
    await button(mobile, "Finance").click();
    await by(mobile, "Find order or posting").fill("099");
    await button(mobile, "Edit order-099").click();
    const last = by(mobile, "order-099 · reference");
    await last.waitFor();
    rec(
      "A narrow screen opens the selected order in the editor",
      (await last.inputValue()) === "DEMO-order-099",
    );
    await last.fill(long);
    await noClip(mobile, 320, "rtl");
    await run(mobile);
    await button(mobile, "Finance").click();
    await by(mobile, "Find order or posting").fill("تصحيح");
    await txt(mobile, "1 of 100 postings").waitFor();
    await noClip(mobile, 320, "rtl");
    await txt(mobile, "order-099 · " + long).evaluate((el) => el.scrollIntoView({ block: "center" }));
    await view(mobile, "rtl-order");
    await mobile.close();
    const prior = (await req(p, path + "/replay?version=4", "POST")).data;
    rec(
      "The collision still replays in its own superseded version",
      prior.matches &&
        prior.stale &&
        prior.result_sha256 === collisionVersion.result_sha256 &&
        prior.report.portfolio.reservation_conflicts[0].blocked_start === 60,
    );
    rec("The older packet is withheld", (await req(p, path + "/packet?version=6")).status === 409);
    const outsider = await open(team.outside);
    rec("Another organization cannot read posting changes", (await req(outsider, path)).status === 404);
    await outsider.close();
  },
  { desktopZoom: true },
);
