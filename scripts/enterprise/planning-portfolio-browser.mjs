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

  await choose(label);
  const editCash = async (change) => {
    await button(p, "Edit all inputs").click();
    const editor = p.locator("textarea.plan-json");
    const draft = JSON.parse(await editor.inputValue());
    change(draft.portfolio);
    await editor.fill(JSON.stringify(draft));
    return (await roll()).portfolio;
  };
  const overview = p.getByRole("region", { name: "Capital overview" });
  const amount = (name) => overview.locator("dl > div").filter({ hasText: name }).locator("dd").innerText();
  const unmatched = await editCash(({ cash }) => {
    delete cash.horizon_years;
    cash.selected = "contract";
    cash.discount_bps = 0;
    cash.flows = [{ day: 365, cents: 25250 }];
    cash.candidates.find((row) => row.id === "contract").annual_extras.staffing = 60000;
  });
  await finance();
  await overview.getByText("Choose the route covered by the dated estimate.").waitFor();
  rec(
    "An unnamed forecast cannot fund the selected investment",
    unmatched.npv_cents === null && unmatched.capital_options.every(row => row.npv_cents === null) &&
      (await amount("Annual net")) === "-$321.50" && (await amount("Net present value")) === "—",
  );
  await expand("Dated cash estimate");
  const route = box(p, "Route covered by this estimate");
  await route.selectOption("extra shift");
  const separated = (await roll()).portfolio;
  await finance();
  await overview.getByText("The dated estimate covers extra shift. It cannot price contract.").waitFor();
  rec(
    "An estimate for an extra shift cannot price a contract for the same orders",
    separated.npv_cents === null && !separated.discounted_schedule.length &&
      separated.capital_options.find(row => row.id === "extra shift").npv_cents === 24950 &&
      separated.capital_options.find(row => row.id === "contract").npv_cents === null &&
      (await amount("Annual net")) === "-$321.50" && (await amount("Net present value")) === "—",
  );
  await noClip(p, 320, "rtl");
  rec("The dated estimate warning reads left to right inside the right-to-left layout",
    await overview.locator(".desk-warning p").evaluateAll((lines) =>
      document.documentElement.dir === "rtl" && lines.length >= 3 &&
      lines.every((line) => getComputedStyle(line).direction === "ltr")));
  await show(overview, "dated-route-hold");
  await noClip(p, 1280);
  await expand("Dated cash estimate");
  await route.selectOption("contract");
  await by(p, "Cash flow 1 · signed minor units").fill("-32150");
  const contracted = (await roll()).portfolio;
  await finance();
  rec(
    "The corrected contract cash flow stays negative",
    contracted.npv_cents === -32750 && (await amount("Net present value")) === "-$327.50" &&
      contracted.capital_options.every(row => row.id === "contract" || row.npv_cents === null),
  );
  await show(overview, "dated-route-corrected");

  const full = await editCash((board) => {
    board.cash = {
      selected: "both",
      flow_candidate: "both",
      candidates: [
        { id: "both", orders: ["order-1", "order-2"], qualified: true },
        { id: "first", orders: ["order-1"], qualified: true },
      ],
      annual_benefit_cents: { "order-1": 100, "order-2": 200 },
      annual_costs_cents: 0,
      capital_cents: 0,
      discount_bps: 0,
      flows: [{ day: 365, cents: 300 }],
    };
  });
  await finance();
  rec(
    "Only the route with both orders can use the full dated estimate",
    full.npv_cents === 300 &&
      full.capital_options.find((row) => row.id === "first").npv_cents === null &&
      (await amount("Net present value")) === "$3.00" &&
      (await txt(p, "In the estimate but unassigned · order-2").count()) === 1,
  );
  await expand("Shared schedule");
  await by(p, "Workstation window 1 end").fill("330");
  const partial = (await roll()).portfolio;
  await finance();
  await overview.getByText("In the estimate but unassigned · order-2").waitFor();
  rec(
    "Losing order-2 keeps one dollar annual net and withholds the three dollar dated estimate",
    partial.annual_net_cents === 100 &&
      partial.npv_cents === null &&
      !partial.discounted_schedule.length &&
      (await amount("Annual net")) === "$1.00" &&
      (await amount("Net present value")) === "—",
  );
  await noClip(p, 320, "rtl");
  await show(overview, "dated-cash-hold");
  await noClip(p, 1280);
  await expand("Shared schedule");
  await by(p, "Workstation window 1 end").fill("480");
  await expand("Dated cash estimate");
  await by(p, "Cash flow 1 · signed minor units").fill("275");
  const repaired = (await roll()).portfolio;
  await finance();
  rec(
    "Restoring the booking uses the revised day 365 amount",
    repaired.npv_cents === 275 &&
      repaired.discounted_schedule[0].day === 365 &&
      (await amount("Net present value")) === "$2.75",
  );
  const rebound = await editCash(({ cash }) => {
    cash.selected = "first";
    cash.flow_candidate = "first";
    cash.flow_orders = ["order-1"];
    cash.flows = [{ day: 365, cents: 100 }];
  });
  await finance();
  await txt(p, "Assigned but outside the estimate · order-2").waitFor();
  rec(
    "A new one-order estimate cannot fund the two-order alternative",
    rebound.npv_cents === 100 &&
      rebound.capital_options.find((row) => row.id === "both").npv_cents === null &&
      (await amount("Net present value")) === "$1.00",
  );
  await show(overview, "dated-cash-corrected");
  await by(p, "Scenario name").fill("Dated estimate for order one");
  await clickFor(p, "Save scenario", "/planning/scenarios", 201);
  await txt(p, "Saved version 1").waitFor();
  const replay = await clickFor(p, "Replay version 1", "/replay");
  rec(
    "The explicit dated order set replays without reassignment",
    replay.matches && !replay.stale && replay.report.portfolio.npv_cents === 100,
  );
});
