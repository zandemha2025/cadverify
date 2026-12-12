import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(async ({ p, rec, button, by, link, txt, view, clickFor, section, noClip }) => {
  p.setDefaultTimeout(8500);
  const box = (p, name) => p.getByRole("combobox", { name, exact: true });
  const library = "/app/decisions/planning";
  const choose = async (name) => {
    await p.goto(library);
    await link(p, name).click();
    await p.getByRole("heading", { name, exact: true }).waitFor();
  };
  const expand = async (name) => {
    const target = section(p, name);
    if (!(await target.evaluate((el) => el.parentElement.open))) await target.click();
  };
  const show = async (locator, name) => {
    await locator.first().waitFor();
    await locator.first().evaluate((el) => el.scrollIntoView({ block: "center" }));
    await view(p, name);
  };
  const roll = async () => {
    const record = await clickFor(p, "Run scenario", "/planning/preview");
    await p.locator(".plan-report:visible").waitFor();
    await txt(p, "Previous result").waitFor({ state: "hidden" });
    return record.report;
  };
  const finance = async () => button(p, "Finance").click();
  const label = "Review a shared supplier outage";
  await choose(label);
  await finance();
  await show(txt(p, "Order reconciliation"), "posting-match");
  await p.getByText(/Calculated \$57.70 · Posted \$57.70/).waitFor();
  await p.getByText(/Calculated \$92.40 · Posted \$92.40/).waitFor();
  rec("Both matched orders display", true);
  for (const [id, amount] of [
    ["order-1", "57.72"],
    ["order-2", "92.38"],
  ]) {
    await expand("Posting · " + id);
    await by(p, id + " · posted · USD").fill(amount);
  }
  const hold = (await roll()).portfolio;
  rec(
    "Equal and opposite mispostings do not cancel",
    hold.actual_cents === 15010 &&
      hold.simulated_benefit_cents === null &&
      hold.order_ledger.map((x) => x.variance_cents).join(",") === "-2,2",
  );
  await finance();
  await show(txt(p, "Reconcile flagged orders against the finance extract."), "posting-hold");
  rec("Two individual exclusions", (await txt(p, "Difference exceeds one minor unit.").count()) === 2);
  rec(
    "No realized savings",
    (await p.locator('[data-total="Realized savings"] summary strong').innerText()) === "—",
  );
  for (const width of [390, 320, 1280]) await noClip(p, width);
  for (const [id, amount] of [
    ["order-1", "57.70"],
    ["order-2", "92.40"],
  ]) {
    await expand("Posting · " + id);
    await by(p, id + " · posted · USD").fill(amount);
  }
  await expand("Investment assumptions");
  await box(p, "Active investment route").selectOption("extra shift");
  await expand("Overtime costs");
  await by(p, "extra shift · Staffing · USD").fill("25.00");
  const corrected = (await roll()).portfolio;
  rec(
    "One selected route, no doubled benefit",
    corrected.capital_options.length === 4 &&
      corrected.finance.opportunity_cents === 30000 &&
      corrected.annual_net_cents === 25350,
  );
  rec(
    "Corrected postings restore only the modeled difference",
    corrected.matched_postings &&
      corrected.simulated_benefit_cents === 990 &&
      corrected.realized_cents === null,
  );
  await finance();
  await expand("Cash flow · extra shift");
  await show(txt(p, "Cash flow · extra shift"), "investment");
  await expand("Investment assumptions");
  await by(p, "extra shift · ready day").fill("13");
  const delayed = (await roll()).portfolio;
  rec(
    "Delayed qualification excludes every order",
    delayed.payback_status === "none" &&
      delayed.npv_cents === null &&
      delayed.finance.opportunity_cents === null,
  );
  await finance();
  await show(txt(p, "Qualification missing or late."), "qualification");
  await expand("Compare part · right");
  await by(p, "right · Hand").fill("L");
  const equivalent = (await roll()).portfolio;
  rec(
    "Same requirements support only a reviewable modeled saving",
    equivalent.net_cents === 480 && !equivalent.automatic_substitution,
  );
  await expand("Compare part · right");
  await by(p, "right · Material").fill("شهادة · 鋼".repeat(12));
  const different = (await roll()).portfolio;
  rec(
    "Material change excludes substitution economics",
    different.differences.includes("material") && different.net_cents === null,
  );
  await finance();
  await show(txt(p, "Standard part candidates"), "family");
  await expand("Supplier dependencies");
  await by(p, "Two · physical resource").fill("independent");
  await expand("Spend and finance");
  const second = by(p, "Two · subcontractor");
  if (!(await second.isVisible())) await box(p, "Spend and finance · fields").selectOption("1");
  await second.fill("independent");
  const supplied = (await roll()).portfolio;
  rec("Only the independent site remains", supplied.uncovered.mill === 5 && supplied.allocation.Two === 5);
  await expand("Exception owner and follow-up");
  await box(p, "Exception category").selectOption("disputed_outcome");
  const reason = "審査 / رصد ".repeat(16).slice(0, 159).trim();
  await by(p, "Reason").fill(reason);
  await roll();
  await by(p, "Scenario name").fill("Reconcile orders");
  const saved = await clickFor(p, "Save scenario", "/planning/scenarios", 201);
  await txt(p, "Saved version 1").waitFor();
  await expand("Exception owner and follow-up");
  await box(p, "Exception status").selectOption("resolved");
  await by(p, "Evidence").fill("DEMO correction");
  await roll();
  await clickFor(p, "Save new version", "/revisions", 201);
  await txt(p, "Saved version 2").waitFor();
  await expand("Exception owner and follow-up");
  await button(p, "Reopen exception").click();
  rec("Reopening removes the displayed evidence", (await by(p, "Evidence").inputValue()) === "");
  rec("Reopening requires another preview", await button(p, "Save new version").isDisabled());
  await roll();
  const reopened = await clickFor(p, "Save new version", "/revisions", 201);
  await txt(p, "Saved version 3").waitFor();
  rec(
    "Reopening clears stale event evidence",
    reopened.inputs.portfolio.exception.state === "open" &&
      reopened.inputs.portfolio.exception.evidence === null,
  );
  await p.goto(library);
  await button(p, "Exceptions").click();
  await show(p.getByText(/1 correction.*Overdue/), "reopened");
  rec("Full multilingual reason preserved", (await p.locator(".desk").innerText()).includes(reason));
  await noClip(p, 390, "rtl");
  await noClip(p, 320);
  await noClip(p, 1280);
  await p.goto(library + "?scenario=" + saved.id + "&version=2");
  await txt(p, "Saved version 2").waitFor();
  await expand("Exception owner and follow-up");
  rec(
    "Closed version remains immutable",
    (await by(p, "Evidence").inputValue()) === "DEMO correction" &&
      (await button(p, "Save new version").count()) === 0,
  );
  await choose("Schedule 100 orders across 14 shifts");
  await finance();
  await txt(p, "100 of 100 postings").waitFor();
  await by(p, "Find order or posting").fill("order-099");
  await txt(p, "1 of 100 postings").waitFor();
  await show(txt(p, "order-099 · DEMO-order-099"), "final-order");
  await expand("Order postings");
  await box(p, "Order postings · fields").selectOption("99");
  const original = await by(p, "order-099 · posted · USD").inputValue();
  await by(p, "order-099 · posted · USD").fill((Number(original) + 0.02).toFixed(2));
  const broken = (await roll()).portfolio;
  rec(
    "Only the edited posting fails",
    broken.order_ledger
      .filter((r) => r.reason)
      .map((r) => r.order)
      .join(",") === "order-099" && !broken.matched_postings,
  );
  await finance();
  await by(p, "Only flagged orders").check();
  await txt(p, "1 of 100 postings").waitFor();
  await show(txt(p, "Difference exceeds one minor unit."), "flagged-order");
  await noClip(p, 390);
  await noClip(p, 1280);
  await choose("Reconcile inventory and four routes");
  await expand("Replenishment and interruption");
  await box(p, "Shortage stops work").selectOption("true");
  await box(p, "Backup asset available").selectOption("false");
  await by(p, "Lost hours").fill("2");
  await by(p, "Loss per hour · USD").fill("50");
  await box(p, "Service test").selectOption("pass");
  let inventory = (await roll()).sector;
  rec(
    "Ownerless downtime stays absent",
    inventory.downtime_cents === null && inventory.replenishment_scenarios.length === 3,
  );
  await expand("Replenishment and interruption");
  await by(p, "Owner review reference").fill("DEMO owner");
  inventory = (await roll()).sector;
  rec(
    "Confirmed interruption and separate freight",
    inventory.downtime_cents === 10000 &&
      inventory.expedite_cents === 100 &&
      !inventory.stock_change_authorized,
  );
  await show(txt(p, "Replenishment scenarios"), "stock");
  await noClip(p, 390);
  await noClip(p, 1280);
});
