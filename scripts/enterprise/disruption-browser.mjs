import { writeFileSync } from "node:fs";
import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(
  async ({ p, open, rec, req, button, txt, section, clickFor, view, noClip, by, zoom, dir, team, link }) => {
    const home = "/app/decisions/planning";
    p.setDefaultTimeout(9000);
    const click = (name) => button(p, name).click();
    const fill = (name, value) => by(p, name).fill(String(value));
    const box = (name, value) => p.getByRole("combobox", { name, exact: true }).selectOption(String(value));
    const ready = async (name) => {
      const target = section(p, name);
      if (!(await target.evaluate((e) => e.parentElement.open))) await target.click();
    };
    async function capture(target, name) {
      await target.waitFor();
      await target.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await view(p, name);
    }
    async function run() {
      const result = await clickFor(p, "Run scenario", "/planning/preview");
      await txt(p, "Previous result").waitFor({ state: "hidden" });
      return result.report;
    }
    async function save(version) {
      const record = await clickFor(
        p,
        version === 1 ? "Save scenario" : "Save new version",
        version === 1 ? "/planning/scenarios" : "/revisions",
        201,
      );
      await txt(p, "Saved version " + version).waitFor();
      rec(
        "Version " + version + " grants no authority or actual savings",
        record.version === version &&
          record.synthetic &&
          !record.release_authorized &&
          record.report.portfolio.realized_cents === null &&
          !record.report.portfolio.automatic_substitution,
      );
      return record;
    }
    async function addLink(id, child, parent) {
      await ready("Change an assembly link");
      await box("Assembly change", "add");
      await fill("Occurrence ID", id);
      await box("Component", child);
      await fill("Parent assembly", parent);
    }
    const issue = "Exception owner and follow-up";
    async function setIssue(state, evidence) {
      await ready(issue);
      await box("Exception status", state);
      if (evidence) await fill("Evidence", evidence);
      await run();
    }
    await p.goto(home + "?exercise=portfolio-exception");
    const name = "Recovery exercise · توريد · 供应";
    await fill("Scenario name", name);
    const base = await save(1);
    const path = "planning/scenarios/" + base.id;
    const report = base.report.portfolio;
    rec(
      "An outage removes both vendors with one underlying capacity",
      report.uncovered.mill === 10 &&
        report.supplier_holds.Two === "shared outage" &&
        report.recovery_days === null,
    );
    rec(
      "A mirrored part cannot contribute a saving",
      report.differences.includes("hand") && report.net_cents === null && !report.reviewable_family,
    );
    await click("Finance");
    await link(p, "Supply risk").click();
    rec(
      "Finance opens the group totals without scrolling past orders",
      await p.locator("#plan-dependencies").evaluate((el) => el.getBoundingClientRect().top < innerHeight),
    );
    await txt(p, "Largest share · 100.00% · Concentration 1").waitFor();
    await box("Group by", "site");
    await txt(p, "Largest share · 60.00% · Concentration 0.52").waitFor();
    await capture(txt(p, "mill · 10 of 10 known units uncovered"), "outage");
    await click("Edit site outage");
    await fill("Unavailable supplier site", "");
    await ready("Supplier dependencies");
    await fill("Two · site", "X");
    await fill("Two · physical resource", "");
    if (!(await by(p, "Two · subcontractor").isVisible())) await box("Spend and finance · fields", 1);
    await fill("Two · subcontractor", "");
    const combined = (await run()).portfolio;
    rec(
      "Unnamed site capacity cannot duplicate a named mill",
      combined.allocation.One === 6 &&
        !combined.allocation.Two &&
        combined.uncovered.mill === 4 &&
        combined.supplier_holds.Two === "shared capacity",
    );
    await ready("Supplier dependencies");
    await fill("Two · required units", "");
    await fill("Two · recovery days", "");
    const unknown = (await run()).portfolio;
    rec(
      "Unknown demand and missing recovery time remain visible",
      unknown.unknown_demand === 1 &&
        unknown.recovery_days === null &&
        unknown.supplier_holds.Two === "recovery time unknown",
    );
    await ready("Supplier dependencies");
    await fill("Two · required units", 5);
    await fill("Two · recovery days", 3);
    await fill("Two · site", "Y");
    await ready("Spend and finance");
    await fill("Two legal parent", "");
    await ready("Supplier dependencies");
    await fill("Two · physical resource", "Field mill");
    await ready("Spend and finance");
    if (!(await by(p, "Two · subcontractor").isVisible())) await box("Spend and finance · fields", 1);
    await fill("Two · subcontractor", "Separate");
    await fill("Two · valid through day", 13);
    const early = (await run()).portfolio;
    rec(
      "Capacity expiring before day 15 cannot supply the four missing units",
      early.uncovered.mill === 4 &&
        early.allocation.One === 6 &&
        early.supplier_holds.Two === "expires before recovery" &&
        early.recovery_days === null,
    );
    await click("Finance");
    await box("Group by", "parent");
    await txt(p, "$60.00 of $100.00 · 60.00%").waitFor();
    await capture(p.getByText(/\$40.00 has no parent/), "unknown-owner");
    rec(
      "Unattributed parent spend stays in the denominator and withholds concentration",
      early.exposure.parent.spend.denominator === 10000 &&
        early.exposure.parent.spend.unattributed === 4000 &&
        early.parent_hhi === null &&
        early.exposure.parent.spend.top === null,
    );
    await box("Measure", "capacity");
    await txt(p, "Known capacity · 6 units").waitFor();
    await capture(txt(p, "Excluded · expires before recovery"), "expires");
    await click("Edit dates · Two");
    await fill("Two · valid through day", 15);
    if (!(await by(p, "Two legal parent").isVisible())) await box("Spend and finance · fields", 0);
    await fill("Two legal parent", "Group 2");
    await ready("Compare part · right");
    await fill("right · Hand", "L");
    await fill("right · Certification", "");
    await ready("Compare part · left");
    await fill("left · Certification", "");
    await addLink("o-2", "assembly", "Press");
    const clear = (await run()).portfolio;
    rec(
      "The inclusive recovery boundary restores independent capacity",
      clear.uncovered.mill === 0 &&
        clear.recovery_days === 3 &&
        clear.exposure.parent.capacity.denominator === 11 &&
        clear.exposure.parent.capacity.hhi === 0.50413223,
    );
    rec(
      "Missing certification blocks the whole comparison",
      clear.missing_fields.join() === "certification" && !clear.reviewable_family && clear.net_cents === null,
    );
    await click("Finance");
    await box("Measure", "capacity");
    await txt(p, "6 units of 11 units · 54.55%").waitFor();
    await txt(p, "Included in the modeled capacity total.").first().waitFor();
    await capture(txt(p, "Largest share · 54.55% · Concentration 0.50413223"), "capacity");
    await box("Measure", "demand");
    await txt(p, "Known demand · 10 units").waitFor();
    await box("Group by", "operation");
    await txt(p, "10 units of 10 units · 100.00%").waitFor();
    await link(p, "Assembly impact").click();
    rec(
      "The assembly shortcut reaches missing requirements",
      await p.locator("#plan-family").evaluate((el) => el.getBoundingClientRect().top < innerHeight),
    );
    await capture(txt(p, "left · unknown / right · unknown"), "certification");
    await ready("Geometry and dimension groups");
    await txt(p, "same-envelope · 20 x 30 x 1 mm · left, right").waitFor();
    for (const side of ["left", "right"]) {
      await ready("Compare part · " + side);
      await fill(side + " · Certification", "DEMO spec");
    }
    const eligible = (await run()).portfolio;
    rec(
      "Two assembly levels expose their occurrences and an unapproved USD 4.80 net",
      eligible.affected_occurrences.join() === "o-1,o-2" &&
        eligible.affected.includes("Press") &&
        eligible.net_cents === 480 &&
        !eligible.automatic_substitution,
    );
    await ready("Family comparison");
    await fill("Commitments · USD", "6.50");
    const loss = (await run()).portfolio;
    rec(
      "An extra six dollars of commitments turns the net negative",
      loss.net_cents === -120 && loss.reviewable_family,
    );
    await click("Finance");
    await txt(p, "o-2 · assembly → Press").waitFor();
    await capture(txt(p, "Modeled net · -$1.20"), "stranded");
    await addLink("cycle", "Press", "left");
    const invalid = (await run()).portfolio;
    rec(
      "A cyclic assembly suppresses the modeled net",
      invalid.bom_conflicts.length > 0 && !invalid.reviewable_family && invalid.net_cents === null,
    );
    await ready("Change an assembly link");
    await box("Assembly change", "remove");
    await box("Link to remove", "cycle");
    await run();
    const second = await save(2);
    rec(
      "Removing the bad link restores only the scoped costs",
      second.report.portfolio.net_cents === -120 && second.report.portfolio.affected_occurrences.length === 2,
    );
    await p.goto(home);
    await click("Exceptions");
    await by(p, "Needs escalation").check();
    const filter = by(p, "Find owner or escalation contact");
    await filter.fill("Nonexistent".repeat(18));
    await click("Clear exception filters");
    await filter.fill("Quality");
    await by(p, "Needs escalation").check();
    await capture(p.getByText(/Needs escalation to Quality/), "escalate");
    await link(p, name + " · v2").click();
    await ready(issue);
    await click("Assign to escalation contact");
    rec(
      "Explicit handoff moves ownership and asks for a new backup",
      (await by(p, "Owner").inputValue()) === "Quality" &&
        (await by(p, "Escalation").inputValue()) === "" &&
        (await button(p, "Save new version").isDisabled()),
    );
    await fill("Escalation", "Plant lead");
    await fill("Due day", 16);
    await fill("Action", "Review the revised recovery date");
    await run();
    const assigned = await save(3);
    rec(
      "The new handoff is current after saving and no longer overdue",
      assigned.inputs.portfolio.exception.owner === "Quality" && !assigned.report.portfolio.overdue_exception,
    );
    await setIssue("resolved", "LAB-04");
    await save(4);
    await ready(issue);
    await click("Reopen exception");
    await run();
    await save(5);
    await setIssue("resolved", "lab-04");
    await clickFor(p, "Save new version", "/revisions", 409);
    await capture(p.getByText(/fresh resolution reference/).first(), "stale-reference");
    rec(
      "A previously used resolution cannot close a reopened exception",
      (await req(p, path)).data.version === 5,
    );
    await setIssue("resolved", "LAB-06");
    await save(6);
    const inbox = (await req(p, "planning/exceptions")).data;
    const item = inbox.exceptions.find((row) => row.id === base.id);
    rec(
      "Handoff history retains one correction and the earlier owner",
      item.observed_corrections === 1 &&
        item.observed_revisions === 6 &&
        item.resolution_seconds >= 0 &&
        (await req(p, path + "?version=2")).data.inputs.portfolio.exception.owner === "Planner",
    );
    const outside = await open(team.outside);
    rec(
      "The exception and spending data are absent in another organization",
      (await req(outside, path)).status === 404 &&
        !(await req(outside, "planning/exceptions")).data.exceptions.some((r) => r.id === base.id),
    );
    await outside.close();
    await p.goto(home + "?exercise=spares-replay");
    const stock = async (kind, id, day, pieces) => {
      await ready("Record a stock movement");
      await box("Movement type", kind);
      await fill("Movement ID", id);
      await fill("Movement day", day);
      await box("Movement confirmed", "yes");
      if (pieces) await fill("Movement pieces", pieces);
    };
    await ready("Source stock totals");
    await fill("Stock location", "");
    await fill("Receipt location", "B");
    const mixed = (await run()).sector;
    rec(
      "An unnamed stock pool cannot combine A and B",
      mixed.location_conflicts.join() === "issue,receipt" &&
        !mixed.reconciled &&
        mixed.finance.inventory_exposure_cents === null,
    );
    await capture(p.getByText(/Wrong or unknown location/), "wrong-store");
    await ready("Source stock totals");
    await fill("Stock location", "A");
    await fill("Receipt location", "A");
    await run();
    await stock("reservation", "crew-1", 11, 5);
    const mismatch = (await run()).sector;
    rec(
      "An unmatched source withholds both the lot and financial exposure",
      !mismatch.reconciled &&
        mismatch.replenishment_scenarios.length === 0 &&
        mismatch.finance.inventory_exposure_cents === null,
    );
    await capture(p.getByText(/Replenishment and inventory valuations/), "unreconciled");
    await save(1);
    const controls = async (count) => {
      await ready("Source stock totals");
      await fill("Source movement count", count);
      await fill("Source closing pieces", -5);
    };
    await controls(3);
    await ready("Replenishment and interruption");
    await fill("Minimum lot", 1);
    await fill("Lead time 1 in days", 1);
    await fill("Lead time 2 in days", 3);
    await fill("Lead time 3 in days", 21);
    const orders = (await run()).sector;
    rec(
      "Lead-time arrivals reflect the intervening reservation and later receipt",
      orders.reconciled &&
        orders.replenishment_scenarios.map((r) => r.quantity).join() === "7,6," &&
        orders.replenishment_scenarios[2].quantity === null &&
        orders.finance.inventory_exposure_cents === 6000,
    );
    rec(
      "A reservation preserves 98 owned piece-days and a 32 cent carrying cost",
      orders.carrying_piece_days === 98 && orders.carrying_cents === 32 && orders.end_owned === 2,
    );
    await capture(p.getByText(/Carrying cost uses 98 piece-days/), "owned-stock");
    await txt(p, "Beyond the inventory horizon. Quantity unknown.").waitFor();
    await capture(txt(p, "6 pieces in this lot · 1 after receipt"), "lead-time");
    await save(2);
    await stock("issue", "issued", 12, 3);
    await box("Use reservation", "crew-1");
    await controls(4);
    const consumed = (await run()).sector;
    rec(
      "A partial issue against held pieces leaves free stock unchanged",
      consumed.end_balance === -5 && consumed.open_reservations["crew-1"] === 2 && consumed.reconciled,
    );
    await save(3);
    await stock("reversal", "returned-to-hold", 13);
    await box("Reverse movement", "issued");
    await controls(5);
    const returned = (await run()).sector;
    rec(
      "Reversing the issue restores the hold without increasing free stock",
      returned.end_balance === -5 &&
        returned.open_reservations["crew-1"] === 5 &&
        returned.reconciled &&
        !returned.stock_change_authorized,
    );
    rec(
      "A temporary physical deficit keeps carrying cost on hold after a reversal",
      consumed.carrying_cents === null &&
        returned.carrying_cents === null &&
        returned.carrying_hold === "Issues exceed the stock on hand outside quarantine.",
    );
    await capture(p.getByText(/Carrying cost unavailable\. Issues exceed/), "carrying-hold");
    await ready("Inspect movement IDs and holds");
    await capture(txt(p, "Reversal · 3 pieces reversing issued"), "reversal");
    const current = await save(4);
    const replay = await req(p, "planning/scenarios/" + current.id + "/replay?version=4", "POST");
    rec(
      "The four inventory versions replay without authority",
      replay.data.matches &&
        replay.data.report.sector.open_reservations["crew-1"] === 5 &&
        replay.data.report.portfolio.realized_cents === null,
    );
    const measured = await zoom(2);
    await click("Results");
    await txt(p, "6 pieces in this lot · 1 after receipt").evaluate((el) =>
      el.scrollIntoView({ block: "center" }),
    );
    rec(
      "Lead date and quantity fit at native 200 percent",
      measured.after.width <= 640 &&
        (await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)),
    );
    const session = await p.context().newCDPSession(p);
    try {
      const { data } = await session.send("Page.captureScreenshot", { format: "png", fromSurface: true });
      writeFileSync(dir + "/lots-zoom.png", Buffer.from(data, "base64"));
    } finally {
      await session.detach();
    }
    await zoom(1);
    const mobile = await open(undefined, 320, 770);
    await mobile.goto(home + "?scenario=" + base.id);
    await txt(mobile, "Saved version 6").waitFor();
    await button(mobile, "Results").click();
    await button(mobile, "Finance").click();
    await noClip(mobile, 320, "rtl");
    await txt(mobile, "o-2 · assembly → Press").evaluate((el) => el.scrollIntoView({ block: "center" }));
    await view(mobile, "assembly-rtl");
    await noClip(mobile, 390);
    await noClip(mobile, 1280);
    await mobile.close();
  },
  { desktopZoom: true },
);
