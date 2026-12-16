// Only generated, noncritical, loopback training records. No external data or integrations.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { checkWorkspace } from "./workspace-browser.mjs";

const hash = (text) => createHash("sha256").update(text).digest("hex");
const file = (csv) => ({ name: "practice.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });

await checkWorkspace(async ({ p, rec, req, button, by, section, clickFor, txt, noClip, view, dir }) => {
  p.setDefaultTimeout(12000);
  const library = "/app/decisions/planning";
  const sheet = p.locator(".plan-sheets");
  const open = async (name) => {
    const target = section(p, name);
    if (!(await target.evaluate((el) => el.parentElement.open))) await target.click();
  };
  const load = async (query = "exercise=spares-replay") => {
    await p.goto(library + "?" + query);
    await open("Scenario worksheets");
  };
  const frame = async (loc, name) => {
    await loc.first().evaluate((el) => el.scrollIntoView({ block: "center" }));
    await view(p, name);
  };
  const download = async (name) => {
    const [d] = await Promise.all([p.waitForEvent("download"), button(p, name).click()]);
    return readFileSync(await d.path(), "utf8");
  };
  const pick = async (table) => p.getByRole("combobox", { name: "Planning worksheet" }).selectOption(table);
  const template = async (table) => {
    await pick(table);
    return download("Download current rows");
  };
  const save = async (version) => {
    const saved = await clickFor(
      p,
      version === 1 ? "Save scenario" : "Save new version",
      version === 1 ? "/planning/scenarios" : "/revisions",
      201,
    );
    await txt(p, "Saved version " + version).waitFor();
    rec(
      "Saved synthetic revision " + version,
      saved.synthetic && saved.version === version && !saved.reviews.length,
    );
    await open("Scenario worksheets");
    return saved;
  };
  const preview = async (csv, code = 200) => {
    await by(p, "Worksheet CSV").setInputFiles(file(csv));
    const data = await clickFor(p, "Preview worksheet", "/planning/worksheet", code);
    if (code === 200) await sheet.getByText(hash(csv), { exact: true }).waitFor();
    return data;
  };
  const scope = p.getByRole("region", { name: "Industrial decision scope" });
  const local = p
    .getByRole("listitem")
    .filter({ has: txt(p, "Local") })
    .filter({ hasText: "Through day" });
  await load();
  const uses = await template("usages");
  const [header, a, b] = uses.trimEnd().split("\r\n");
  const dup = uses + a + "\r\n";
  const repeated = await preview(dup);
  rec(
    "Exact replay preserves two uses and one noncritical target",
    repeated.report.worksheets.usages.rows === 3 &&
      repeated.report.worksheets.usages.unique === 2 &&
      repeated.report.sector.selected_use.part === "Tag-A" &&
      repeated.report.sector.selected_use.equipment === "Rack-A" &&
      repeated.report.sector.uses[1].status === "hold" &&
      repeated.report.sector.source_writes === 0,
  );
  await scope.getByText("Fictional lot matches this baseline").waitFor();
  await frame(scope, "matched");
  const movements = await template("movements");
  const measures = await template("inspections");
  const bad = measures.replace(",30000,", ",30051,");
  const outside = await preview(bad);
  const sector = outside.report.sector;
  rec(
    "A measured 30051 exceeds 30050 despite the accepted text",
    !sector.lot_reviewed &&
      sector.inspection_results[0].status === "outside acceptance criteria" &&
      sector.lot_issues.includes("One or more required measurements do not match.") &&
      !sector.packet_current &&
      outside.report.status === "hold",
  );
  await scope.getByText("Lot evidence on hold").waitFor();
  const measured = p.getByRole("region", { name: "Lot measurements" });
  await measured.getByText(/Outside acceptance criteria/i).waitFor();
  await frame(measured, "outside");
  const first = await save(1);
  await pick("inspections");
  await preview(measures.replace("DEMO-LOT", "SECOND-LOT"), 422);
  await sheet.getByText(/Check the lot, certificate/).waitFor();
  rec(
    "Mismatched certificate cannot silently replace an attached finding",
    (await button(p, "Save new version").count()) === 0 || (await button(p, "Save new version").isDisabled()),
  );
  await frame(sheet.getByText(/Check the lot, certificate/), "other-certificate");
  await button(p, "Discard file").click();
  const corrected = measures.replace(",30000,", ",30050,");
  const fixed = await preview(corrected);
  rec(
    "At 30050 the matching lot still has no release authority",
    fixed.report.sector.lot_reviewed &&
      fixed.report.sector.lot_issues.length === 0 &&
      !fixed.report.sector.packet_current &&
      fixed.report.denied_actions.includes("release") &&
      fixed.synthetic &&
      fixed.report.sector.realized_savings === null,
  );
  await scope.getByText("Fictional lot matches this baseline").waitFor();
  await frame(measured, "corrected");
  const second = await save(2);
  const path = "planning/scenarios/" + second.id;
  const previous = (await req(p, path + "?version=1")).data;
  rec(
    "Earlier inspection replays its original file and loses packet access",
    second.id === first.id &&
      second.inputs.sheets.inspections.csv === corrected &&
      previous.stale &&
      previous.inputs.sheets.inspections.csv === bad &&
      previous.input_sha256 === first.input_sha256 &&
      previous.input_sha256 !== second.input_sha256 &&
      (await req(p, path + "/packet?version=1")).status === 409 &&
      (await req(p, path + "/replay?version=1", "POST")).data.matches,
  );
  await open("Scope and stock policy");
  await by(p, "Drawing tolerance · µm").fill("25");
  const changed = await clickFor(p, "Run scenario", "/planning/preview");
  rec(
    "A tolerance-only revision breaks the lot binding without changing the measurement",
    !changed.report.sector.lot_reviewed &&
      changed.report.sector.baseline_sha256 !== second.report.sector.baseline_sha256 &&
      changed.report.sector.use_sha256 === second.report.sector.use_sha256 &&
      changed.report.sector.inspection_results[0].status === "matched",
  );
  await scope.getByText("The certificate belongs to a different use or drawing baseline.").waitFor();
  await open("Compare drawing and certificate");
  await frame(scope.getByText("Lot evidence on hold"), "changed");
  await noClip(p, 320);
  await frame(scope.getByText("Lot evidence on hold"), "changed-mobile");
  await noClip(p);
  const third = await save(3);
  rec(
    "Third version pins the changed tolerance and retains both worksheet digests",
    third.inputs.spares.baseline.tolerance_um === 25 &&
      third.inputs.sheets.inspections.file_sha256 === hash(corrected) &&
      third.inputs.sheets.usages.file_sha256 === hash(dup) &&
      !third.report.sector.lot_reviewed &&
      (await req(p, path + "/packet?version=2")).status === 409,
  );
  await load();
  const costs = await template("offers");
  const noPrice = costs.replace(",920,", ",,");
  const unknown = await preview(noPrice);
  const route = unknown.report.sector.alternatives[2];
  rec(
    "Ten pieces without a local price give a 957 cent ceiling and no total",
    route.route === "local" &&
      route.ceiling_cents === 957 &&
      route.total_cents === null &&
      route.estimated_delta_cents === null &&
      route.missing_terms.join() === "unit" &&
      unknown.report.sector.alternatives[0].total_cents === 10025,
  );
  const assumptions = p.getByRole("region", { name: "Trial price assumptions" });
  const summary = await assumptions.innerText();
  rec(
    "The trial price and route worksheet use separate charges for ten pieces",
    summary.includes("$100.00") &&
      summary.includes("10 pieces") &&
      summary.includes("$8.00") &&
      summary.includes("$12.00") &&
      summary.includes("$3.00") &&
      summary.includes("separate charges") &&
      unknown.report.sector.break_even_each_cents === 850,
  );
  await frame(assumptions, "trial-price");
  await local.getByText(/Break-even limit · \$9\.57/).waitFor();
  await local.getByText("Cost breakdown").click();
  await frame(local, "ceiling");
  const noFreight = await preview(noPrice.replaceAll(",300,", ",,"));
  const held = noFreight.report.sector.alternatives[2];
  await local.getByText("Missing costs · unit price, freight").waitFor();
  rec(
    "Unknown freight removes the limit instead of counting as zero",
    held.ceiling_cents === null &&
      held.total_cents === null &&
      !(await local.getByText(/Break-even limit/).count()),
  );
  await frame(local, "uncosted");
  const restored = await preview(costs);
  const amounts = restored.report.sector.alternatives.map((x) => x.total_cents);
  rec(
    "Stock original local and on-demand terms reproduce all four lot totals",
    amounts.join() === "10025,10325,9625,9625" &&
      restored.report.sector.alternatives[2].estimated_delta_cents === 375,
  );
  const plants = await template("plants");
  const expiring = await preview(plants.replace("DEMO-COM-01,30,active", "DEMO-COM-01,11,active"));
  rec(
    "An effective plant at review is rechecked on day twelve",
    expiring.report.sector.review_plants.join() === "Y" &&
      !expiring.report.sector.eligible_plants.length &&
      expiring.report.sector.plant_holds.Y === "expired" &&
      expiring.report.sector.supplier_lead_days === null,
  );
  const outage = await preview(plants.replace(/(DEMO-COM-01,30,)active/, "$1revoked"));
  rec(
    "Revoking the only matching facility removes delivery and holds the lot",
    outage.report.sector.eligible_plants.length === 0 &&
      outage.report.sector.plant_holds.Y === "revoked" &&
      !outage.report.sector.lot_reviewed &&
      outage.report.sector.supplier_lead_days === null &&
      outage.report.sector.alternatives.slice(1).every((x) => x.total_cents === null),
  );
  await frame(txt(p, "Site Y"), "revoked");
  await load();
  await pick("usages");
  await preview(uses + a.replace("noncritical", "unknown") + "\r\n", 422);
  await sheet.getByText(/Row 4 conflicts/).waitFor();
  await button(p, "Discard file").click();
  const ambiguous = await preview(
    uses.replace("outdoor,B,holder01,,", "label holder,B,holder01,noncritical,"),
  );
  rec(
    "Ambiguous uses with identical geometry cannot inherit a price",
    !ambiguous.report.sector.scope_eligible &&
      !ambiguous.report.sector.selected_use &&
      !ambiguous.report.sector.alternatives.length,
  );
  const missing = await preview(uses.replace("noncritical,id", "noncritical,"));
  rec(
    "An empty match column cannot claim ID resolution",
    !missing.report.sector.scope_eligible &&
      !missing.report.sector.selected_use &&
      !missing.report.sector.lot_reviewed,
  );
  const unmatched = await preview(uses.replace("noncritical,id", "noncritical,filename"));
  rec(
    "A filename never grants scope to a matching shape",
    !unmatched.report.sector.scope_eligible &&
      !unmatched.report.sector.lot_reviewed &&
      unmatched.report.sector.break_even_each_cents === null &&
      !unmatched.report.sector.alternatives.length,
  );
  await scope.getByText(/No unique in-scope use/).waitFor();
  await frame(scope, "unmatched");
  const filename = await save(1);
  rec(
    "The excluded decision cannot export a review packet",
    (await req(p, "planning/scenarios/" + filename.id + "/packet")).status === 409,
  );
  const long = "صناعي" + "棚".repeat(150);
  await pick("usages");
  const moved = await preview([header, a.replace("Rack-A", long), b, ""].join("\r\n"));
  rec(
    "Another equipment tag cannot inherit the original purchase or inspection",
    moved.report.sector.selected_use.equipment === long &&
      !moved.report.sector.lot_reviewed &&
      !moved.report.sector.reconciled &&
      moved.report.sector.simulated_delta_cents === null &&
      moved.report.sector.alternatives.every((x) => x.total_cents === null),
  );
  await scope.getByText("Price comparison withheld").waitFor();
  await noClip(p, 390, "rtl");
  await button(p, "Results").click();
  await scope.getByText(long).waitFor();
  await noClip(p, 390, "rtl");
  await frame(scope, "mixed-rtl");
  await noClip(p, 320);
  await frame(scope, "mixed-narrow");
  await noClip(p, 1440);
  await frame(scope, "mixed-wide");
  await load();
  const inputs = { usages: uses, movements, plants, inspections: bad, offers: noPrice };
  let outcome;
  for (const [table, csv] of Object.entries(inputs)) {
    await pick(table);
    outcome = await preview(csv);
  }
  const { worksheets, sector: combined } = outcome.report;
  rec(
    "Five attached source files retain all digests and no write authority",
    Object.keys(worksheets).length === 5 &&
      Object.entries(inputs).every(([k, v]) => worksheets[k].file_sha256 === hash(v)) &&
      !combined.lot_reviewed &&
      combined.alternatives[2].ceiling_cents === 957 &&
      combined.first_shortage.day === 10 &&
      combined.end_balance === 0 &&
      combined.source_writes === 0 &&
      combined.movement_count === 2 &&
      outcome.synthetic,
  );
  writeFileSync(
    dir + "/worksheet-review.json",
    JSON.stringify({ worksheets, result_sha256: outcome.result_sha256 }, null, 2),
  );
  await frame(sheet.getByText(hash(noPrice)), "five-sheets");

  await load();
  await button(p, "Edit all inputs").click();
  const editor = p.locator("textarea.plan-json");
  const changedSite = JSON.parse(await editor.inputValue());
  const spare = changedSite.spares;
  spare.plants.push({
    ...spare.plants[1],
    name: "alternate",
    site: "Z",
    qualified_site: "Z",
    qualification: "DEMO-SCOPE-Z",
  });
  spare.outage_site = "Y";
  spare.alternatives.find((row) => row.route === "on_demand").plant = "alternate";
  await editor.fill(JSON.stringify(changedSite));
  const calendar = p.getByRole("region", { name: "Delivery calendar" });
  const run = async () => {
    const response = await clickFor(p, "Run scenario", "/planning/preview");
    await p.getByText("Previous result", { exact: true }).waitFor({ state: "hidden" });
    return response.report.sector;
  };
  const movedSite = await run();
  await calendar.getByText(/does not match an eligible delivery site/).waitFor();
  await txt(p, "Excluded · calendar belongs to another site").waitFor();
  const displaced = movedSite.alternatives.find((row) => row.route === "on_demand");
  rec(
    "Plant Z cannot use the closed site Y calendar for delivery or an on-demand price",
    movedSite.eligible_plants.join() === "alternate" &&
      movedSite.arrival_min === null &&
      movedSite.supplier_lead_days === null &&
      movedSite.capacity.assignments.length === 0 &&
      displaced.total_cents === null &&
      displaced.ceiling_cents === null &&
      displaced.estimated_delta_cents === null &&
      movedSite.alternatives[0].total_cents === 10025,
  );
  await frame(calendar, "calendar-mismatch");
  const changeSite = async (site) => {
    await open("Capacity and cost");
    await by(p, "Capacity calendar site").fill(site);
    await by(p, "Transport minutes").fill("25");
    return run();
  };
  const blank = await changeSite("");
  await calendar.getByText(/calendar has no physical site/).waitFor();
  rec("The only eligible site does not become the default calendar", blank.arrival_min === null);
  const unknownSite = await changeSite(long);
  await calendar.getByText(long, { exact: false }).waitFor();
  rec("An unknown multilingual site cannot borrow capacity", unknownSite.arrival_min === null);
  await noClip(p, 320, "rtl");
  await frame(calendar, "calendar-mixed-narrow");
  await noClip(p, 1280);
  const alternate = await changeSite("Z");
  await calendar.getByText("Modeled arrival · Day 1 · 06:50").waitFor();
  rec(
    "A Z calendar with 25 minutes of transport restores arrival at minute 410 but no lot approval",
    alternate.arrival_min === 410 &&
      alternate.supplier_lead_days === 1 &&
      alternate.alternatives.find((row) => row.route === "on_demand").total_cents === 9625 &&
      !alternate.lot_reviewed &&
      !alternate.on_demand_review,
  );
  await frame(calendar, "calendar-corrected");

  const millLimit = async (minutes) => {
    await open("Capacity and cost");
    await by(p, "Mill free minutes").fill(minutes);
    return run();
  };
  const heldDelivery = (result, missing) => {
    const demand = result.alternatives.find((row) => row.route === "on_demand");
    const stock = result.alternatives.find((row) => row.route === "stock");
    return result.overload_min.mill === missing && result.arrival_min === null &&
      result.supplier_lead_days === null && demand.total_cents === null &&
      demand.ceiling_cents === null && demand.estimated_delta_cents === null &&
      stock.total_cents === 10025;
  };
  const short = await millLimit("360");
  await calendar.getByText("No confirmed arrival").waitFor();
  await calendar.getByText("10 minutes short").waitFor();
  await calendar.getByText("Setup takes 5 minutes per job", { exact: false }).waitFor();
  await txt(p, "Excluded · delivery unconfirmed").waitFor();
  rec(
    "Two mill setups block the on-demand price and leave the stock route unchanged",
    heldDelivery(short, 10),
  );
  const stockOffer = p.getByRole("region", { name: "Supply routes" })
    .getByRole("listitem").filter({ has: txt(p, "Stock") }).filter({ hasText: "Through day" });
  const readings = [];
  for (const width of [1280, 320, 390]) {
    await noClip(p, width, width === 320 ? "rtl" : "ltr");
    await frame(calendar, "setup-short-" + width);
    await frame(stockOffer, "setup-stock-" + width);
    const reading = await stockOffer.evaluate(el => ({
      text: el.innerText.replace(/\s+/g, " "),
      order: getComputedStyle(el).direction,
      frame: document.documentElement.dir,
      fits: el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1,
    }));
    readings.push(reading.fits && reading.order === "ltr" && reading.frame === (width === 320 ? "rtl" : "ltr") &&
      reading.text.includes("Stock · $100.25") && reading.text.includes("10 pieces · Through day 30 · USD"));
    rec("Setup shortfall fits " + width + "px", await calendar.evaluate((node) =>
      node.scrollWidth <= node.clientWidth + 1 && node.clientWidth > 0));
  }
  rec("The stock route keeps quantity, currency and price together in both reading directions", readings.length === 3 && readings.every(Boolean));
  await noClip(p, 1280);
  const oneShort = await millLimit("369");
  await calendar.getByText("1 minute short").waitFor();
  rec("A single missing minute still withholds delivery",
      heldDelivery(oneShort, 1));
  const unknownTime = await millLimit("");
  await calendar.getByText("Confirm job time and free minutes").waitFor();
  rec("Missing free time stays unknown even with an open shift",
      heldDelivery(unknownTime, null));
  await frame(calendar, "setup-unconfirmed");
  const exactFit = await millLimit("370");
  await calendar.getByText("Modeled arrival · Day 1 · 06:50").waitFor();
  rec(
    "Exactly 370 free minutes restore the modeled arrival and on-demand total",
    exactFit.arrival_min === 410 && exactFit.overload_min.mill === 0 &&
      exactFit.alternatives.find((row) => row.route === "on_demand").total_cents === 9625 &&
      !exactFit.on_demand_review && !exactFit.lot_reviewed &&
      (await calendar.locator(".desk-warning").count()) === 0,
  );
  await frame(calendar, "setup-restored");
  await open("Capacity and cost");
  await by(p, "Setup minutes per job").fill("6");
  const longerSetup = await run();
  await calendar.getByText("2 minutes short").waitFor();
  rec("One extra setup minute on each of two jobs consumes two free minutes",
      heldDelivery(longerSetup, 2));
});
