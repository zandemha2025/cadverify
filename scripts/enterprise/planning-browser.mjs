import { checkWorkspace } from "./workspace-browser.mjs";

const planning = "/app/decisions/planning";

async function checkQuantities({ rec, team, open, button, by, view, clickFor, noClip }) {
  const member = await open(team.editor);
  const check = "/planning/quantity-check";
  const requests = [];
  member.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith(check))
      requests.push(request.postDataJSON());
  });
  await member.goto(planning);
  const panel = member.getByRole("region", { name: "Check quantities" });
  const mode = panel.getByRole("combobox", { name: "Calculation", exact: true });
  const status = panel.getByRole("status");
  const clear = button(panel, "Clear quantities");
  const hand = by(panel, "Pieces on hand");
  const held = by(panel, "Reserved pieces");
  const demand = by(panel, "Additional demand");
  const pairs = by(panel, "Usable pairs needed");
  const yieldField = by(panel, "Expected yield (%)");
  const capacity = by(panel, "Available starts (optional)");
  await panel.waitFor();
  rec(
    "Members start without assumed stock or demand",
    (await hand.inputValue()) === "" && (await held.inputValue()) === "" && (await demand.inputValue()) === "",
  );
  await hand.fill("10");
  await demand.fill("11");
  await demand.press("Enter");
  await panel.getByRole("alert").waitFor();
  rec(
    "Unknown reservations stop the check and focus the missing count",
    requests.length === 0 && (await held.evaluate((node) => node === document.activeElement)),
  );
  await held.fill("2");
  const stock = await clickFor(member, "Check quantities", check);
  await status.waitFor();
  rec(
    "A member sees the shortage after reservations without supplying a price",
    requests.length === 1 &&
      Object.keys(requests[0]).sort().join() === "demand,kind,on_hand,reserved" &&
      stock.result.available === 8 &&
      stock.result.gap === 3 &&
      (await status.innerText()) === "8 pieces available. 3 pieces short.",
  );
  await noClip(member, 1280);
  await view(member, "quantity-stock");
  await held.fill("١٢".repeat(200));
  rec("Editing a count clears the previous quantity result", (await status.count()) === 0);
  await button(panel, "Check quantities").click();
  await panel.getByRole("alert").waitFor();
  rec(
    "Ambiguous pasted quantities are kept for correction",
    requests.length === 1 && (await held.inputValue()).length === 400,
  );
  await held.fill("");
  await mode.selectOption("pairs");
  rec(
    "Pair demand and yield do not inherit piece quantities",
    (await pairs.inputValue()) === "" && (await yieldField.inputValue()) === "" && (await capacity.inputValue()) === "",
  );
  await pairs.fill("61");
  await yieldField.fill("90");
  const unknown = await clickFor(member, "Check quantities", check);
  await status.waitFor();
  rec(
    "Missing capacity stays unknown after rounding up starts",
    unknown.result.starts === 68 &&
      unknown.result.short_starts === null &&
      (await status.innerText()) === "68 starts needed. Capacity unknown.",
  );
  await capacity.fill("65");
  const short = await clickFor(member, "Check quantities", check);
  await status.waitFor();
  rec(
    "Explicit capacity exposes the three missing starts",
    short.result.short_starts === 3 && (await status.innerText()) === "68 starts needed. 3 starts over capacity.",
  );
  await noClip(member, 320, "rtl");
  await status.scrollIntoViewIfNeeded();
  await view(member, "quantity-pairs-rtl");
  await mode.selectOption("stock");
  rec(
    "Switching quantities preserves unfinished stock without reusing a result",
    (await hand.inputValue()) === "10" &&
      (await demand.inputValue()) === "11" &&
      (await held.inputValue()) === "" &&
      (await status.count()) === 0,
  );
  await clear.click();
  await mode.selectOption("pairs");
  rec(
    "Clear also removes the other quantity draft",
    (await pairs.inputValue()) === "" && (await yieldField.inputValue()) === "" && (await capacity.inputValue()) === "",
  );
  await member.context().close();
}

await checkWorkspace(async (workspace) => {
  const { p, rec, team, open, button, by, link, txt, view, clickFor, section, noClip } = workspace;
  p.setDefaultTimeout(7000);
  await checkQuantities(workspace);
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
  await section(p, "Tool life").click();
  await by(p, "Reserved cycles").fill("150");
  const constrained = await roll();
  const limit = p.getByText(/Other orders reserve 150 of 300 rated cycles/);
  await limit.waitFor();
  const repair = constrained.report.sector.options.find((option) => option.action === "refurbish");
  rec(
    "Refurbishment leaves 150 cycles after reservations and the order is 51 short",
    repair.plan === "hold" &&
      repair.cycles_short === 51 &&
      repair.cycle_limit.available === 150 &&
      (await limit.innerText()).includes("at most 150 cycles"),
  );
  await noClip(p, 320, "rtl");
  await limit.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await view(p, "reserved-tool");
  await noClip(p, 1280);
  await section(p, "Tool life").click();
  await by(p, "Reserved cycles").fill("99");
  const exact = await roll();
  rec("Releasing 51 cycles restores the exact fit", exact.report.sector.options[0].plan === "review");
  await section(p, "Tool life").click();
  await by(p, "Reserved cycles").fill("0");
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
  await p.setViewportSize({ width: 1280, height: 900 });
  const choose = async (name) => {
    await loadLibrary();
    const target = link(p, name);
    await target.focus();
    await p.keyboard.press("Enter");
    await p.getByRole("heading", { name, exact: true }).waitFor();
    rec("Editable · " + name, await button(p, "Run scenario").isVisible());
  };
  const total = async (name, expected) => {
    const text = await p.locator('[data-total="' + name + '"] summary strong').innerText();
    rec(name + " = " + expected, text === expected);
  };
  const trial = async (id, route = "", offline = "", start = "", end = "") => {
    await section(p, "Move a job").click();
    await by(p, "Test a schedule change").check();
    await p.locator("[name=trial_job]").selectOption(id);
    await p.locator("[name=trial_route]").selectOption(route);
    await p.locator("[name=trial_out]").selectOption(offline);
    if (offline) {
      await by(p, "Outage start minute").fill(start);
      await by(p, "Outage end minute").fill(end);
    }
  };

  await choose("Reconcile inventory and four routes");
  await txt(p, "Comparable supply routes").waitFor();
  await button(p, "Finance").click();
  await total("Addressable spend", "$100.00");
  await total("Qualified opportunities", "$300.00");
  await total("Inventory at risk", "$10.00");
  await total("Documented local spend", "$30.00");
  await total("Realized savings", "—");
  await section(p, "Qualified opportunities").click();
  await p
    .getByText(/already assigned to another route/)
    .first()
    .waitFor();
  await view(p, "finance-drill");
  await section(p, "Qualified opportunities").click();
  await section(p, "Realized savings").click();
  await txt(p, "DEMO-BASE-1").first().waitFor();
  const openOrigins = async () => {
    const summary = section(p, "Origin documents");
    if (!(await summary.evaluate(item => item.parentElement.open))) await summary.click();
  };
  const originRow = (field) => by(p, "Component 3 · " + field);
  const claim = p.getByRole("combobox", { name: "Component 3 · origin", exact: true });
  await openOrigins();
  await originRow("amount · USD").fill("30.00");
  await claim.selectOption("local");
  await originRow("origin reference").fill("DEMO-ORIGIN-A");
  const duplicate = (await roll()).report.sector;
  await button(p, "Finance").click();
  const originCard = p.locator('[data-total="Documented local spend"]');
  await originCard.locator("summary").click();
  const reasons = originCard.getByText(/Repeated origin reference/);
  await reasons.first().waitFor();
  rec(
    "Repeated origin lines preserve declared amounts and remove double credit",
    duplicate.local_cents === 6000 && duplicate.finance.documented_local_cents === 0 &&
      duplicate.finance.excluded_origin_cents === 10000 && (await reasons.count()) === 2 &&
      (await originCard.locator("strong").first().innerText()) === "$0.00",
  );
  await noClip(p, 320, "rtl");
  await reasons.first().evaluate(item => item.scrollIntoView({ block: "center" }));
  await view(p, "origin-repeated-320");
  await noClip(p, 1280);
  await openOrigins();
  await originRow("origin reference").fill("DEMO-ORIGIN-B");
  await originRow("origin valid through day").fill("11");
  const expired = (await roll()).report.sector.finance;
  rec("A distinct expired line earns no credit", expired.documented_local_cents === 3000 &&
    expired.origins[2].reason === "Expired origin record.");
  await openOrigins();
  await originRow("origin valid through day").fill("12");
  const valid = (await roll()).report.sector.finance;
  await button(p, "Finance").click();
  rec("Two separate lines valid through release document sixty dollars",
    valid.documented_local_cents === 6000 && valid.excluded_origin_cents === 4000 &&
      (await originCard.locator("strong").first().innerText()) === "$60.00");
  if (!(await originCard.evaluate(card => card.open))) await originCard.locator("summary").click();
  await originCard.evaluate(card => card.scrollIntoView({ block: "center" }));
  await view(p, "origin-corrected");
  await openOrigins();
  await originRow("origin valid through day").fill("");
  await originRow("origin reference").fill("");
  await originRow("amount · USD").fill("35.00");
  await claim.selectOption("unknown");
  await by(p, "Component 1 · origin reference").fill("");
  const origin = await roll();
  rec(
    "Local reference removed, no gain posted",
    origin.report.sector.finance.documented_local_cents === 0 &&
      origin.report.portfolio.realized_cents === null,
  );
  await total("Documented local spend", "$0.00");
  await section(p, "Spend and finance").click();
  const spendLine = by(p, "Two · spend reference");
  const originalLine = await spendLine.inputValue();
  const firstLine = await by(p, "One · spend reference").inputValue();
  await spendLine.fill(firstLine);
  const repeated = (await roll()).report;
  await button(p, "Finance").click();
  const card = p.locator('[data-total="Addressable spend"]');
  if (!(await card.evaluate(el => el.open))) await card.locator("summary").click();
  const heldLines = card.getByText(/Repeated spend reference/);
  await heldLines.first().waitFor();
  const parent = repeated.portfolio.exposure.parent;
  rec(
    "One repeated spend line holds money and shares while capacity remains visible",
    repeated.status === "hold" && repeated.blockers.some(row => row.code === "spend_reference") &&
      repeated.portfolio.finance.addressable_cents === null && repeated.portfolio.finance.currency === "USD" &&
      parent.spend.denominator === null && parent.capacity.denominator === origin.report.portfolio.exposure.parent.capacity.denominator &&
      parent.capacity.denominator > 0 && (await heldLines.count()) === 2 &&
      (await card.locator("strong").first().innerText()) === "—",
  );
  await card.evaluate(el => el.scrollIntoView({ block: "center" }));
  await view(p, "spend-line-held");
  await card.locator("summary").click();
  const spendForm = section(p, "Spend and finance");
  if (!(await spendForm.evaluate(el => el.parentElement.open))) await spendForm.click();
  await spendLine.fill(originalLine);
  await by(p, "Two · spend currency").fill("EUR");
  const mixed = await roll();
  rec(
    "Different currencies never summed",
    mixed.report.portfolio.parent_hhi === null &&
      mixed.report.blockers.some((row) => row.code === "currency"),
  );
  await total("Addressable spend", "—");
  await section(p, "Addressable spend").click();
  await p
    .getByText(/Convert all rows/)
    .first()
    .waitFor();
  await view(p, "currency-hold");
  for (const width of [1440, 1280, 768, 390, 320]) {
    await noClip(p, width);
    await noClip(p, width, "rtl");
  }
  await noClip(p, 1280);
  await choose("Remove the sole eligible site");
  await p
    .getByText(/Excluded · site ineligible/)
    .first()
    .waitFor();
  await section(p, "Scope and stock").click();
  await by(p, "Unavailable facility").fill("");
  const restored = await roll();
  rec(
    "Restored modeled facility",
    restored.report.sector.eligible_plants.join() === "Y" &&
      restored.report.sector.supplier_lead_days === 1,
  );
  await button(p, "Schedule").click();
  await trial("order-2", "", "workstation", "330", "480");
  const blocked = await roll();
  rec(
    "180 + 180 cannot fit a single 240-minute window",
    blocked.report.portfolio.booked_count === 1 &&
      blocked.report.portfolio.comparison.routes[1].available === 450,
  );
  await txt(p, "Route comparison · order-2").waitFor();
  await view(p, "held-job");
  await trial("order-2", "alternate", "workstation", "330", "480");
  const alternate = await roll();
  rec(
    "Only active alternate recovers second job",
    alternate.report.portfolio.booked_count === 2 &&
      alternate.report.portfolio.comparison.routes[2].available === null,
  );
  await view(p, "alternate-job");
  await trial("order-1");
  await p.locator("[name=trial_ready]").fill("150");
  const move = await roll();
  rec(
    "Moving one job identifies the other delayed order",
    move.report.portfolio.comparison.changed[1].id === "order-2" &&
      move.report.portfolio.comparison.changed[1].now === null,
  );
  await by(p, "Scenario name").fill("تجربة · 跨班次 · " + "Maschinenbelegungsplanung".repeat(4));
  const savedSchedule = await clickFor(p, "Save scenario", "/planning/scenarios", 201);
  await txt(p, "Saved version 1").waitFor();
  const competing = await open();
  await competing.goto(p.url());
  await txt(competing, "Saved version 1").waitFor();
  await section(competing, "Shared schedule").click();
  await by(competing, "workstation reservation 1 end").fill("135");
  await clickFor(competing, "Run scenario", "/planning/preview");
  await clickFor(competing, "Save new version", "/revisions", 201);
  await txt(competing, "Saved version 2").waitFor();
  await by(p, "Pieces on hand").fill("12");
  await roll();
  await clickFor(p, "Save new version", "/revisions", 409);
  await link(p, "Open latest in a new tab").waitFor();
  rec("Conflict leaves unsaved inputs intact", (await by(p, "Pieces on hand").inputValue()) === "12");
  await view(p, "reservation-conflict");
  await p.goto(planning + "?scenario=" + savedSchedule.id);
  await txt(p, "Saved version 2").waitFor();
  await section(p, "Shared schedule").click();
  rec(
    "Competing reservation persisted",
    (await by(p, "workstation reservation 1 end").inputValue()) === "135",
  );
  await choose("Change a fixture used 100 times");
  await section(p, "Fixture and affected").click();
  await by(p, "Fixture revision").fill("B");
  await p.getByRole("combobox", { name: /Fixture and affected uses · fields/ }).selectOption("16");
  await by(p, "link-99 · style").fill("آخر · 最後");
  const family = await roll();
  rec(
    "Edit last use without dropping earlier changes",
    family.inputs.tooling.uses[99].style === "آخر · 最後" &&
      family.inputs.tooling.tool.revision === "B" &&
      family.report.sector.affected_uses.length === 0,
  );
  await choose("Check paired demand and weekly capacity");
  await section(p, "Weekly ramp").click();
  await by(p, "Week 1 · Available minutes").fill("120");
  const ramp = await roll();
  rec(
    "Seven starts short in the first week",
    ramp.report.sector.ramp.hold && ramp.report.sector.ramp.weeks[0].short_starts === 7,
  );
  await section(p, "Weekly ramp and demand").click();
  await view(p, "weekly-ramp");
  await choose("Reconcile duplicate invoices and rejects");
  const invoicePanel = section(p, "Bid, invoices").locator("..");
  const invoiceFact = (label) => txt(invoicePanel, label).locator("..").locator("dd");
  const runInvoice = async () => {
    const result = await roll();
    if (!(await invoicePanel.evaluate((panel) => panel.open))) await section(p, "Bid, invoices").click();
    await invoiceFact("Invoice total").waitFor();
    return result.report.sector;
  };
  const route = p.getByRole("combobox", { name: "Invoice comparison route", exact: true });
  const routeHold = txt(
    p,
    "Choose the invoice comparison route in Invoice reconciliation to see the error per pair.",
  );
  const errorPerPair = invoiceFact("Error per pair (US cents)");
  const rejects = invoiceFact("Rejected pieces");
  const late = invoiceFact("Late shipments");
  await section(p, "Invoice reconciliation").click();
  await route.selectOption("");
  const unbound = await runInvoice();
  await routeHold.waitFor();
  rec(
    "An unselected invoice route keeps the invoice total and withholds the error",
    unbound.invoice_cents === 27180 && unbound.error_each_cents === null &&
      (await invoiceFact("Invoice total").innerText()) === "$271.80" &&
      (await invoiceFact("Invoice comparison route").innerText()) === "Unknown" &&
      (await errorPerPair.innerText()) === "Unknown",
  );
  await routeHold.evaluate((node) => node.scrollIntoView({ block: "center" }));
  await view(p, "invoice-no-route");

  const observations = async (value, day) => {
    await section(p, "Invoice observations").click();
    // Change both copies of the same invoice. A mismatch must still quarantine the row.
    for (const i of [1, 2]) {
      const id = "Row " + i + " · 00019 · ";
      await by(p, id + "Rejected left").fill(value);
      await by(p, id + "Rework minutes").fill(value);
      await by(p, id + "Shipped day").fill(day);
    }
  };
  await section(p, "Invoice reconciliation").click();
  await route.selectOption("refurbish");
  await observations("", "");
  const missing = await runInvoice();
  rec(
    "The selected refurbishment route restores the one cent error per pair",
    missing.error_each_cents === 1 && (await routeHold.count()) === 0 &&
      (await invoiceFact("Invoice comparison route").innerText()) === "Refurbish" &&
      (await errorPerPair.innerText()) === "1",
  );
  await noClip(p, 320, "rtl");
  await rejects.waitFor();
  rec(
    "Missing observations stay unknown independently of the invoice total",
    missing.matched_count === 1 && missing.invoice_cents === 27180 &&
      missing.rejected_pieces.L === null && missing.rejected_pieces.R === 3 &&
      missing.rework_minutes === null && missing.late_shipments === null &&
      (await rejects.innerText()) === "L Unknown · R 3" &&
      (await invoiceFact("Rework minutes").innerText()) === "Unknown" && (await late.innerText()) === "Unknown",
  );
  await rejects.evaluate((node) => node.scrollIntoView({ block: "center" }));
  await view(p, "invoice-missing-rtl");
  await noClip(p, 1280);
  await observations("0", "10");
  const measured = await runInvoice();
  rec(
    "Measured zero rejects and on-time shipments remain zero",
    measured.rejected_pieces.L === 0 && measured.rejected_pieces.R === 3 &&
      measured.rework_minutes === 0 && measured.late_shipments === 0 &&
      (await rejects.innerText()) === "L 0 · R 3" &&
      (await invoiceFact("Rework minutes").innerText()) === "0" && (await late.innerText()) === "0",
  );
  await rejects.evaluate((node) => node.scrollIntoView({ block: "center" }));
  await view(p, "invoice-measured");
  await section(p, "Invoice reconciliation").click();
  await by(p, "Row 2 · 00019 · USD").fill("271.81");
  const invoice = await runInvoice();
  rec(
    "One cent difference quarantines the duplicate",
    invoice.invoice_conflicts.includes("00019") && invoice.invoice_cents === null &&
      invoice.matched_count === 0 && invoice.late_shipments === null &&
      (await invoiceFact("Invoice total").innerText()) === "—" && (await late.innerText()) === "Unknown",
  );
  await invoiceFact("Invoice conflicts").evaluate((node) => node.scrollIntoView({ block: "center" }));
  await view(p, "invoice-dispute");
  await choose("Hold an unsupported process");
  await section(p, "Process evidence").click();
  await by(p, "Density kg m3").fill("190");
  const process = await roll();
  rec(
    "One corrected measurement does not grant approval",
    process.report.sector.process_review &&
      process.report.sector.options.every((row) => row.total_cents === null),
  );
  await choose("Schedule 100 orders across 14 shifts");
  await button(p, "Schedule").click();
  await p.getByRole("combobox", { name: "Week", exact: true }).selectOption("1");
  await txt(p, "Resources · week 2").waitFor();
  await trial("order-070", "", "operator-0", "10080", "10560");
  const absent = await roll();
  rec(
    "Week-two worker absence removes exactly the affected job",
    absent.report.portfolio.booked_count === 99 && absent.report.portfolio.unbooked[0].id === "order-070",
  );
  await txt(p, "Resources · week 2").waitFor();
  await p
    .getByText(/Offline · Day 8/)
    .first()
    .waitFor();
  await view(p, "worker-absent");
  for (const width of [1280, 390, 320]) await noClip(p, width);
  await noClip(p, 1280);
  await choose("Review a shared supplier outage");
  await section(p, "Spend and finance").click();
  await by(p, "Unavailable supplier site").fill("");
  const partial = await roll();
  rec("Shared mill counted once", partial.report.portfolio.uncovered.mill === 4);
  await section(p, "Exception owner").click();
  await by(p, "Owner").fill("回復 · متابعة");
  const again = await roll();
  rec("Second preview still targets the first save", again.inputs.portfolio.exception.version === 1);
  const result = await clickFor(p, "Save scenario", "/planning/scenarios", 201);
  rec("Saved the edited exception", result.inputs.portfolio.exception.owner === "回復 · متابعة");
  await txt(p, "Saved version 1").waitFor();
  await p.reload();
  await txt(p, "Saved version 1").waitFor();
  rec("Saved outage replays with all edits", (await clickFor(p, "Replay version 1", "/replay")).matches);
});
