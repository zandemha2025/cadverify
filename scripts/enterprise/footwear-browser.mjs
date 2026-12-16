// Invented, signed loopback scenarios. Timing covers the file picker through the rendered result.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { checkWorkspace } from "./workspace-browser.mjs";

const hash = (text) => createHash("sha256").update(text).digest("hex");
const file = (csv) => ({ name: "practice.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
const toCSV = (rows) => rows.join("\r\n") + "\r\n";

// Only expand generated fixtures with no commas, quotes or line breaks inside values.
function generate(csv, n, replace) {
  const [cols, ...rows] = csv.trimEnd().split("\r\n");
  const fields = cols.split(",");
  if (csv.includes('"') || rows.some((row) => row.split(",").length !== fields.length))
    throw Error("Expected simple training rows.");
  return toCSV([
    cols,
    ...Array.from({ length: n }, (_, i) => {
      const values = rows[i % rows.length].split(",");
      const row = Object.fromEntries(fields.map((key, k) => [key, values[k]]));
      Object.assign(row, replace(row, i));
      return fields.map((key) => row[key]).join(",");
    }),
  ]);
}

await checkWorkspace(async ({ p, rec, req, button, by, section, clickFor, txt, dir, noClip, view }) => {
  p.setDefaultTimeout(12000);
  const library = "/app/decisions/planning";
  const sheet = p.locator(".plan-sheets");
  const open = async (name) => {
    const target = section(p, name);
    if (!(await target.evaluate((el) => el.parentElement.open))) await target.click();
  };
  const load = async (query = "exercise=tooling-ramp") => {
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
  await load();
  const uses = await template("uses");
  const row = uses.split("\r\n")[1];
  const replay = await preview(uses + row + "\r\n");
  rec(
    "Family replay counts eight exact uses from nine rows",
    replay.report.worksheets.uses.rows === 9 &&
      replay.report.sector.use_count === 8 &&
      replay.report.sector.pairs_possible,
  );
  const first = await save(1);
  await pick("uses");
  await preview(uses + row.replace(",pair,", ",piece,"), 422);
  rec(
    "A conflicting unit cannot replace the earlier version",
    (await sheet.getByRole("alert").innerText()).includes("Row 10 conflicts") &&
      (await button(p, "Save new version").isDisabled()) &&
      (await req(p, "planning/scenarios/" + first.id)).data.input_sha256 === first.input_sha256,
  );
  rec(
    "A rejected upload cannot display the previous ready verdict",
    (await txt(p, "Previous calculation · Pending changes are excluded.").isVisible()) &&
      !(await sheet.getByText("Ready for simulation review").count()),
  );
  await frame(sheet.getByRole("alert"), "unit-conflict");
  await button(p, "Discard file").click();

  const evidence = await template("evidence");
  const market = generate(evidence, 2, (row) => (row.list === "MRSL" ? { market: "NA" } : {}));
  const incomplete = await preview(market);
  const reason = incomplete.report.sector.material_review;
  rec(
    "One market leaves exactly four manufacturing uses on hold",
    reason.RSL.covered === 8 && reason.MRSL.hold && reason.MRSL.uncovered.join("|") === "MLEU|MREU|SLEU|SREU",
  );
  await open("4 uncovered");
  await txt(p, "MLEU · MREU · SLEU · SREU").waitFor();
  await frame(txt(p, "Coverage on day 10"), "uncovered");
  const second = await save(2);
  const replacement = generate(
    evidence,
    4,
    (row, i) =>
      [
        {},
        { market: "NA" },
        { expires: 9, reference: "former" },
        { market: "EU", reference: "current", review_day: 10 },
      ][i],
  );
  await pick("evidence");
  const backup = await preview(replacement);
  rec(
    "An effective replacement fills the remaining market only",
    backup.report.sector.plan === "review" &&
      backup.report.sector.report_findings[2].reason === "Expired before run" &&
      backup.report.sector.report_findings[3].uses === 4 &&
      backup.report.sector.material_review.MRSL.covered === 8,
  );
  await frame(txt(p, "Coverage on day 10"), "replacement");
  const third = await save(3);
  const endpoint = "planning/scenarios/" + third.id;
  const past = (await req(p, endpoint + "?version=2")).data;
  rec(
    "Earlier worksheet remains inspectable without reusing the packet",
    past.stale &&
      past.input_sha256 === second.input_sha256 &&
      past.inputs.sheets.evidence.csv === market &&
      (await req(p, endpoint + "/packet?version=2")).status === 409 &&
      (await req(p, endpoint + "/replay?version=3", "POST")).data.matches,
  );
  const sites = await template("sites");
  const directory = generate(sites, 2, (row, i) =>
    i ? { site: "X", qualified_site: "X", external_id: "DEMO-X" } : { suspensions: "5:6" },
  );
  const held = await preview(directory);
  rec(
    "Suspension at transfer blocks site Y even with an active sister site",
    held.report.sector.facility_status === "denied" &&
      held.report.worksheets.sites.scope_counts.review === 1 &&
      held.inputs.tooling.facility.site === "Y",
  );
  await frame(sheet.getByText("Site Y · denied"), "site-suspension");
  await noClip(p, 1440);
  await noClip(p, 320);
  await frame(sheet.getByText("Site Y · denied"), "site-mobile");
  await noClip(p, 390, "rtl");
  await noClip(p, 1280);
  await button(p, "Detach site permissions").click();
  await sheet.getByText(hash(directory), { exact: true }).waitFor({ state: "hidden" });
  await open("Facility, transfer");
  await by(p, "Planned run day").fill("16");
  const expired = await clickFor(p, "Run scenario", "/planning/preview");
  rec(
    "Date change reopens both lists without editing the reports",
    expired.report.sector.missing_evidence.join("|") === "MRSL|RSL" && !expired.inputs.sheets.sites,
  );
  await load();
  const all = [],
    affected = [];
  const related = generate(uses, 100, (row, i) => {
    const id = i < 8 ? row.id : "link-" + String(i).padStart(3, "0");
    all.push(id);
    if (i < 52) affected.push(id);
    return {
      id,
      style: i < 8 ? row.style : "Transfer " + Math.floor(i / 8),
      fixture: i < 52 ? "F-02" : "F-03",
    };
  });
  await preview(related);
  const scoped = generate(evidence, 2, () => ({ applies_to: all.join("|") }));
  await pick("evidence");
  const before = await preview(scoped);
  rec(
    "A wider family rechecks the eight-use bid without rejecting the transfer",
    before.report.sector.use_count === 100 &&
      before.report.sector.pairs_possible &&
      before.report.sector.transfer_status === "review" &&
      before.report.sector.material_review.RSL.covered === 100 &&
      before.report.sector.material_review.MRSL.covered === 100 &&
      !before.report.sector.bid_comparable &&
      before.report.status === "hold",
  );
  const base = await save(1);
  await open("Facility, transfer");
  await by(p, "Insert revision").fill("C");
  const move = await clickFor(p, "Run scenario", "/planning/preview");
  const expected = affected.sort().join(" · ");
  await txt(p, expected).waitFor();
  rec(
    "A revised insert reopens 52 of 100 uses and leaves the other 48 alone",
    move.report.sector.transfer_status === "hold" &&
      move.report.sector.affected_uses.join(" · ") === expected,
  );
  await frame(txt(p, expected), "affected");
  const revision = await save(2);
  rec(
    "Revision two retains both original files and retires the previous transfer packet",
    base.id === revision.id &&
      base.input_sha256 !== revision.input_sha256 &&
      revision.inputs.sheets.uses.file_sha256 === hash(related) &&
      revision.inputs.sheets.evidence.file_sha256 === hash(scoped) &&
      (await req(p, "planning/scenarios/" + base.id + "/packet?version=1")).status === 409,
  );
  const timings = {};
  async function time(name, csv, run, verify) {
    const ms = [];
    let prior;
    for (let i = 0; i <= 5; i++) {
      if (i && name === "returns") {
        await p.reload();
        await p.getByLabel(/Returned records CSV/).waitFor();
      }
      const start = performance.now();
      const value = await run(csv);
      const elapsed = Math.round(performance.now() - start);
      rec(
        name + " exact 1,000-row result " + i,
        verify(value) &&
          value.synthetic &&
          (!prior ||
            (prior.input_sha256 === value.input_sha256 && prior.result_sha256 === value.result_sha256)),
      );
      if (i) ms.push(elapsed);
      prior = value;
    }
    timings[name] = {
      ms,
      median_ms: [...ms].sort((a, b) => a - b)[2],
      input_sha256: prior.input_sha256,
      result_sha256: prior.result_sha256,
      file_sha256: hash(csv),
      bytes: Buffer.byteLength(csv),
    };
    writeFileSync(dir + "/worksheet-times.json", JSON.stringify(timings, null, 2));
    return prior;
  }
  async function runSheet(name, csv, verify) {
    await pick(name);
    return time(
      name,
      csv,
      async (text) => {
        const value = await preview(text);
        await sheet
          .getByText(/1,?000 rows/)
          .first()
          .waitFor();
        await p.getByText(/A worksheet is pending/).waitFor({ state: "hidden" });
        return value;
      },
      (value) => {
        const receipt = value.report.worksheets[name];
        return (
          receipt.rows === 1000 &&
          receipt.unique === 1000 &&
          receipt.file_sha256 === hash(csv) &&
          verify(value.report.sector, receipt, value.inputs.tooling)
        );
      },
    );
  }
  await load();
  const family = generate(uses, 1000, (_, i) => ({
    id: String(i).padStart(6, "0"),
    style: "宽幅 · أزرق · " + Math.floor(i / 8),
  }));
  await runSheet(
    "uses",
    family,
    (s, r, t) =>
      s.use_count === 1000 &&
      s.pairs_possible &&
      s.plan === "hold" &&
      t.uses[0].id === "000000" &&
      t.uses[999].id === "000999" &&
      s.material_review.MRSL.uncovered.length === 1000,
  );
  await frame(sheet.getByText("Family uses · 1000 rows · 1000 unique"), "thousand-uses");
  await noClip(p, 320);
  await noClip(p, 1280);
  await load();
  const factoryRows = generate(sites, 1000, (_, i) =>
    i === 0
      ? {}
      : {
          site: "Plant" + i,
          qualified_site: "Plant" + i,
          external_id: "ID" + i,
          status: ["active", "suspended", "active", "unknown"][i % 4],
          expires: i % 4 === 2 ? "9" : "15",
        },
  );
  await runSheet(
    "sites",
    factoryRows,
    (s, r) =>
      s.facility_status === "review" &&
      r.matched &&
      ["denied", "expired", "review", "unknown"].every((key) => r.scope_counts[key] === 250),
  );
  await frame(sheet.getByText(/Directory checks/), "thousand-sites");
  await load();
  const reports = generate(evidence, 1000, (_, i) => ({
    reference: "R-" + String(i).padStart(4, "0"),
    expires: i < 998 ? "9" : "10",
  }));
  await runSheet(
    "evidence",
    reports,
    (s) =>
      s.plan === "review" &&
      s.report_findings.filter((item) => item.reason === "Expired before run").length === 998 &&
      s.material_review.MRSL.covered === 8 &&
      s.material_review.RSL.covered === 8,
  );
  await by(p, "Find a material report").fill("R-0999");
  const findings = p.getByRole("region", { name: "Material evidence by use" });
  rec(
    "Filter a current material report among expired reports",
    (await findings.locator("li").count()) === 1 &&
      (await findings.innerText()).includes("Counted for review · 8 uses"),
  );
  await frame(by(p, "Find a material report"), "thousand-reports");
  await by(p, "Find a material report").fill("n".repeat(145));
  await txt(p, "No matching reports.").waitFor();
  await noClip(p, 320);
  await noClip(p, 1280);
  await load();
  await by(p, "Good pairs · S").fill("880");
  const changed = await clickFor(p, "Run scenario", "/planning/preview");
  rec(
    "Changing the order first invalidates weekly demand",
    changed.report.sector.pairs === 1000 && changed.report.sector.demand_conflicts.length > 0,
  );
  const demand = generate(await template("demand"), 1000, (_, i) => ({
    id: "W-" + i,
    use_id: i < 880 ? "SLNA" : "MLNA",
    quantity: 1,
  }));
  await runSheet(
    "demand",
    demand,
    (s) =>
      !s.demand_conflicts.length && s.demand_by_size.S === 880 && s.demand_by_size.M === 120 && s.ramp.hold,
  );
  await open("Prepare a frozen estimate");
  await by(p, "Pilot order line").fill("00042");
  await p.getByRole("combobox", { name: "Estimated route" }).selectOption("refurbish");
  await clickFor(p, "Run estimate", "/planning/preview");
  const anchor = await save(1);
  const returns = generate(await download("Download return template"), 1000, (_, i) => ({
    invoice: "I-" + i,
    production_ref: "P-" + i,
    inspection_ref: "Q-" + i,
    event_at: "2026-05-12T00:00:00Z",
    scheduled_start: "2026-05-09T12:00:00Z",
    actual_start: "2026-05-09T12:30:00Z",
    due_at: "2026-05-10T23:59:00Z",
    shipped_at: "2026-05-11T00:00:00Z",
    received_at: "2026-05-11T11:00:00Z",
    accepted_pairs: 1,
    rejected_left: 2,
    rejected_right: 3,
    rework_minutes: 11,
    downtime_minutes: 13,
    discarded_cycles: 5,
    final_cost: "",
    status: "paid",
  }));
  await time(
    "returns",
    returns,
    async (csv) => {
      await p.getByLabel(/Returned records CSV/).setInputFiles(file(csv));
      const data = await clickFor(p, "Compare returned file", "/planning/preview");
      await txt(p, "Against saved version 1 · refurbish").waitFor();
      await p.getByText(/A pilot change is pending/).waitFor({ state: "hidden" });
      return data;
    },
    (value) => {
      const check = value.report.sector.returned;
      return (
        check.rows === 1000 &&
        check.matched.length === 1000 &&
        check.accepted_pairs === 1000 &&
        check.forecast_sha256 === anchor.result_sha256 &&
        check.invoice_cents === null &&
        check.unpriced.length === 1000 &&
        check.error_cents === null &&
        check.validation_samples === 0 &&
        check.realized_cents === null &&
        check.external_writes === 0
      );
    },
  );
  await frame(txt(p, "Against saved version 1 · refurbish"), "thousand-returns");
  const invoices = section(p, "Invoices without a price");
  rec(
    "The unpriced invoice count fits above the individual references",
    (await invoices.innerText()).includes("1000") &&
      !(await invoices.evaluate((el) => el.parentElement.open)),
  );
  await invoices.click();
  const actual = await invoices.evaluate((el) => el.parentElement.querySelector("p").innerText);
  rec(
    "The full list of unpriced invoices remains available",
    actual ===
      Array.from({ length: 1000 }, (_, i) => "I-" + i)
        .sort()
        .join(" · "),
  );
  await noClip(p, 320);
  await noClip(p, 1280);
  await load("example=spares");
  const movements = await template("movements");
  const stock = await preview(movements.replace("receipt,12", "receipt,9"));
  rec(
    "Stock movement sheet recalculates industrial balance without a price",
    stock.report.sector.first_shortage === null &&
      stock.report.sector.end_balance === 0 &&
      stock.report.sector.simulated_delta_cents === null,
  );
  await load();
  const dueWeek = async (week) => {
    await open("Weekly ramp");
    await by(p, "Due week · M").fill(week);
    const value = await clickFor(p, "Run scenario", "/planning/preview");
    await txt(p, "Previous result").waitFor({ state: "hidden" });
    return value.report.sector;
  };
  const early = await dueWeek("1");
  const shortage = txt(p, "Week 1 is 120 pairs short. By then, 60 pairs are available for 180 due.");
  await shortage.waitFor();
  rec(
    "Week one stays 120 pairs short even though the final total is 180",
    early.plan === "hold" &&
      early.ramp.accepted_pairs === 180 &&
      early.ramp.first_gap.week === 1 &&
      early.ramp.first_gap.short === 120 &&
      early.options.every((row) => row.calendar.arrival_min === null),
  );
  await noClip(p, 320, "rtl");
  const repair = early.options.find((row) => row.action === "refurbish");
  const costGap = p.locator('.plan-report > .plan-metrics [data-metric="Refurbish over target"]');
  const option = p.locator(".plan-choice").filter({ hasText: "Refurbish" }).first();
  rec(
    "The weekly hold leaves the 270 dollar refurbishment order on target",
    repair.total_cents === 27000 && early.target_cents === 27000 && repair.variance_cents === 0 &&
      (await costGap.locator("dt").innerText()) === "Refurbish · target gap" &&
      (await costGap.locator("strong").innerText()) === "$0.00" &&
      (await costGap.innerText()).includes("On target · Order total $270.00") &&
      (await option.innerText()).includes("Order cost matches the target.") &&
      !(await option.innerText()).includes("$0.00 over target"),
  );
  rec("Week one stays readable in a right-to-left layout", await shortage.evaluate((el) =>
    document.documentElement.dir === "rtl" && getComputedStyle(el.closest("p")).direction === "ltr"));
  await frame(shortage, "week-one-gap");
  await noClip(p, 1280);
  const timely = await dueWeek("2");
  rec(
    "Restoring the due week returns the 582-minute modeled arrival",
    timely.plan === "review" && !timely.ramp.hold && timely.options[0].calendar.arrival_min === 582,
  );
  const editTooling = async (change) => {
    await button(p, "Edit all inputs").click();
    const editor = p.locator("textarea.plan-json");
    const inputs = JSON.parse(await editor.inputValue());
    change(inputs.tooling);
    await editor.fill(JSON.stringify(inputs));
    const value = await clickFor(p, "Run scenario", "/planning/preview");
    await txt(p, "Previous result").waitFor({ state: "hidden" });
    return value.report.sector;
  };
  const fixtureName = "検査 · تجربة · " + "工具".repeat(32);
  const onOtherTool = await editTooling((tooling) => {
    for (const use of tooling.uses) {
      if (use.market === "NA" && use.size === "M") use.fixture = fixtureName;
      if (use.market === "EU" && use.size === "S") {
        use.fixture = "F-03";
        use.fixture_revision = "C";
        use.approved_fixtures = ["C"];
      }
    }
  });
  const warning = p.getByRole("region", { name: "Fixture coverage" });
  const reviewFixture = button(p, "Review fixture for MLNA");
  await reviewFixture.waitFor();
  const calendarText = async (text) => {
    const heading = option.getByText("Refurbish calendar", { exact: true });
    if (!(await heading.evaluate((el) => el.parentElement.open))) await heading.click();
    await option.getByText(text, { exact: true }).waitFor();
  };
  await calendarText("No confirmed arrival");
  rec(
    "A medium pair in another market cannot replace the ordered fixture use",
    onOtherTool.fixture_gap.uses.join() === "MLNA" && !onOtherTool.fixture_gap.sizes.length &&
      onOtherTool.demand_by_size.M === 120 && !onOtherTool.pairs_possible && !onOtherTool.bid_comparable &&
      onOtherTool.transfer_status === "hold" && (await warning.innerText()).includes(fixtureName) &&
      onOtherTool.options.every((row) => !row.calendar.assignments.length && row.calendar.arrival_min === null),
  );
  for (const width of [1280, 390, 320]) {
    await noClip(p, width, width === 320 ? "rtl" : "ltr");
    await frame(warning, "fixture-order-" + width);
    rec("The ordered fixture and review action fit " + width + "px",
        await warning.evaluate((el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1));
  }
  await reviewFixture.press("Enter");
  const leftFixture = by(p, "MLNA · fixture ID");
  await leftFixture.and(p.locator("input:focus")).waitFor();
  rec("Review opens the exact fixture ID for the ordered use",
      (await leftFixture.inputValue()) === fixtureName && (await by(p, "MLEU · fixture ID").inputValue()) === "F-02");
  await frame(leftFixture, "fixture-assignment-320");
  await leftFixture.fill("F-02");
  await by(p, "MRNA · fixture ID").fill("F-02");
  const rerunOrder = async () => {
    const value = await clickFor(p, "Run scenario", "/planning/preview");
    await txt(p, "Previous result").waitFor({ state: "hidden" });
    return value;
  };
  const pairedOrder = await rerunOrder();
  await warning.waitFor({ state: "hidden" });
  await noClip(p, 1280);
  await calendarText("Modeled arrival · Day 1 · 09:42");
  rec(
    "Correcting both sides restores arrival without moving another market",
    pairedOrder.report.sector.plan === "review" && pairedOrder.report.sector.options[0].calendar.arrival_min === 582 &&
      pairedOrder.inputs.tooling.uses.filter((use) => use.fixture === "F-03").map((use) => use.id).sort().join() === "SLEU,SREU",
  );
  await frame(option, "fixture-corrected");
  await by(p, "Shift minutes").fill("641");
  const shortShift = (await rerunOrder()).report.sector;
  await calendarText("No confirmed arrival");
  await option.getByText("The shift needs 1 more minute for this option.", { exact: true }).waitFor();
  rec(
    "A shift one minute short removes only the affected arrival",
    shortShift.options[0].short_min === 1 && !shortShift.options[0].calendar.assignments.length &&
      shortShift.options[0].calendar.arrival_min === null && shortShift.options[1].calendar.arrival_min === 462,
  );
  await noClip(p, 320);
  await frame(option, "one-minute-short");
  await noClip(p, 1280);
  await by(p, "Shift minutes").fill("642");
  const wholeShift = (await rerunOrder()).report.sector;
  await calendarText("Modeled arrival · Day 1 · 09:42");
  rec("Restoring the last free shift minute restores refurbishment",
      wholeShift.plan === "review" && wholeShift.options[0].calendar.arrival_min === 582);
  await load();
  const spent = await editTooling((tooling) => {
    tooling.shift_min = 60;
    tooling.calendar.batch_size = 50;
    tooling.calendar.commitments = [{ resource: "tool", start: 580, end: 590 }];
  });
  await calendarText("No confirmed arrival");
  const required = option.getByText(/552 min required for this order/);
  await required.waitFor();
  const deficit = spent.options[0];
  rec(
    "Shift extension includes commitments even when no time remains",
    spent.free_min === 0 && deficit.shift_needed_min === 642 && deficit.short_min === 582 &&
      !deficit.calendar.assignments.length && deficit.calendar.arrival_min === null &&
      spent.options.every(row => !row.calendar.conflicts) &&
      deficit.calendar.unbooked[0].reason === "not enough shift time" &&
      (await option.innerText()).includes("M · not enough shift time") &&
      (await required.innerText()).includes("90 min already committed. 642 min in total · 582 min short"),
  );
  for (const width of [320, 390, 1280]) {
    await noClip(p, width, width === 320 ? "rtl" : "ltr");
    await frame(required, "fixture-committed-" + width);
  }
  if (await button(p, "Use form").isVisible()) await button(p, "Use form").click();
  await open("Good pairs and available time");
  const shift = by(p, "Shift minutes");
  await shift.fill(String(Number(await shift.inputValue()) + deficit.short_min));
  const restoredShift = await rerunOrder();
  await calendarText("Modeled arrival · Day 1 · 09:42");
  const slots = option.locator("li small").filter({ hasText: "Batch " });
  await slots.nth(4).waitFor();
  const captions = await slots.allInnerTexts();
  const restored = restoredShift.report.sector.options[0];
  rec(
    "The first batch of each size includes its setup once and the order recovers",
    restoredShift.inputs.tooling.shift_min === 642 && restoredShift.inputs.tooling.calendar.batch_size === 50 &&
      !restored.calendar.conflicts && restored.calendar.arrival_min === 582 && restored.short_min === 0 &&
      captions.length === 5 &&
      ["235 min including 135 min setup", "100 min", "68 min", "115 min including 15 min setup", "34 min"]
        .every((expected, i) => captions[i].endsWith(expected)) &&
      captions[2].startsWith("Batch 3 of 3") && captions[4].startsWith("Batch 2 of 2"),
  );
  for (const width of [320, 390, 1280]) {
    await noClip(p, width, width === 320 ? "rtl" : "ltr");
    await frame(slots.nth(2), "fixture-batches-" + width);
  }
  await load();
  const noLot = await editTooling((tooling) => {
    delete tooling.calendar.material_ready;
  });
  const lotHold = txt(p, "Material availability is unknown.");
  await lotHold.waitFor();
  rec(
    "Omitting material readiness withholds every arrival",
    noLot.options.every((row) => row.calendar.arrival_min === null) &&
      noLot.options[0].calendar.unbooked[0].reason === "material readiness unknown",
  );
  await frame(lotHold, "lot-hold");
  await open("Production calendar");
  const readyMinute = by(p, "Production material ready minute");
  rec("The missing ready minute has no invented default", (await readyMinute.inputValue()) === "");
  await readyMinute.fill("0");
  const onHand = await clickFor(p, "Run scenario", "/planning/preview");
  await lotHold.waitFor({ state: "hidden" });
  rec("Explicit material on hand restores the fit", onHand.report.sector.options[0].calendar.arrival_min === 582);
  const suspended = await editTooling((tooling) => {
    tooling.facility.status = "revoked";
  });
  rec(
    "Revoked tooling sites lose the shift assignments and arrival",
    suspended.facility_status === "denied" &&
      suspended.options.every((row) => !row.calendar.assignments.length && row.calendar.arrival_min === null),
  );
  await load();
  const atReceipt = await editTooling(({ facility }) => {
    facility.suspensions = [[6, 9]];
  });
  const denied = txt(p, "Site eligibility is denied.");
  await denied.first().waitFor();
  rec(
    "A receiving suspension after the planned transfer blocks every arrival",
    atReceipt.facility_status === "denied" && atReceipt.plan === "hold" &&
      atReceipt.transfer_status === "hold" &&
      atReceipt.options.every(row => !row.calendar.assignments.length && row.calendar.arrival_min === null),
  );
  await frame(denied, "transfer-site-dates");
  await load();
  let originalTransfer;
  const unsigned = await editTooling(({ transfer }) => {
    originalTransfer = structuredClone(transfer);
    delete transfer.receipts;
    delete transfer.authorized_by;
  });
  const incompleteTransfer = txt(p, "Transfer record missing owner authorization, receipt.");
  await incompleteTransfer.waitFor();
  rec(
    "A received flag cannot replace the owner authorization and receipt",
    unsigned.transfer_status === "hold" &&
      unsigned.transfer_missing.join() === "owner authorization,receipt" &&
      unsigned.options.every((row) => row.calendar.arrival_min === null),
  );
  await frame(incompleteTransfer, "transfer-record-hold");
  const received = await editTooling((tooling) => {
    tooling.transfer = originalTransfer;
  });
  rec(
    "Restored transfer records return the matched fixture to review",
    received.transfer_status === "review" && received.options[0].calendar.arrival_min === 582,
  );
  await open("Bid and transfer");
  await p.getByRole("combobox", { name: "Transfer inspection", exact: true }).selectOption("");
  const noInspection = await clickFor(p, "Run scenario", "/planning/preview");
  await txt(p, "Transfer record missing receiving inspection.").waitFor();
  rec(
    "A receipt without a receiving inspection cannot schedule production",
    noInspection.report.sector.transfer_status === "hold" &&
      noInspection.report.sector.options[0].calendar.assignments.length === 0,
  );
  await load();
  let originalBid;
  const noRoute = await editTooling(({ bid }) => {
    originalBid = structuredClone(bid);
    delete bid.route;
  });
  await txt(p, "Bid missing process route.").waitFor();
  rec(
    "Removing the bid route withholds the converted price",
    noRoute.plan === "hold" && !noRoute.bid_comparable && noRoute.converted_bid_cents === null,
  );
  const noUses = await editTooling((tooling) => {
    tooling.bid = structuredClone(originalBid);
    delete tooling.bid.uses;
  });
  const unscoped = txt(p, "Bid missing covered use IDs.");
  await unscoped.waitFor();
  rec(
    "Deleting covered uses cannot turn the bid into a generic price",
    !noUses.bid_comparable && noUses.converted_bid_cents === null && noUses.options[0].fee_ceiling_cents === 7920,
  );
  await frame(unscoped, "unscoped-bid");
  const matchedBid = await editTooling((tooling) => {
    tooling.bid = originalBid;
  });
  await open("Bid, invoices");
  const bidPanel = section(p, "Bid, invoices").locator("..");
  await bidPanel.getByText("$270.00", { exact: true }).waitFor();
  rec(
    "Restoring the route and all eight uses recovers the 270 dollar bid",
    matchedBid.bid_comparable && matchedBid.converted_bid_cents === 27000 && matchedBid.plan === "review",
  );
  await frame(bidPanel, "scoped-bid");
});
