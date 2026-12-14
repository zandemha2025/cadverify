// Disposable member and viewer, with local exercises disabled.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { checkWorkspace } from "./workspace-browser.mjs";

const path = "/app/decisions/planning";
const stock = {
  title: "Étagère · قطع الغيار · " + "材料".repeat(50),
  part: "Bin-27", revision: "C", site: "倉庫", duty: "label holder", geometry: "CAD-27", commodity: "plate",
  on_hand: 8, reserved: 3, review_day: 0, station: "Cut", quantity: 4, currency: "sar",
  movement_id: "Job", movement_type: "issue", movement_day: 2, movement_units: 7,
};
const tooling = {
  title: "Tool life · 38", style: "Runner", season: "Winter", market: "EU", size: "38", revision: "C",
  left_id: "Sole-L", right_id: "Sole-R", left_mesh: "CAD-L", right_mesh: "CAD-R", intent: "trial",
  fixture: "F", process: "inspection_fixture", site: "Assembly", run_day: 5, serial: "FX-82", tool_revision: "B",
  tool_site: "Storage", sides: "both", rated: 400, counter: 240, reserved: 50, quantity: 100,
  shift_min: 480, committed_min: 60, minutes_per_start: 3, setup_min_per_size: 10,
  action: "reuse", stop_min: 15, available_cycles: 110, paired_yield_percent: 80,
  resource: "Inspection bench", job: "Check", window_start: 5, window_end: 90, ready: 0, due: 60,
  duration: 10, qualified: "yes",
};

function unpriced(plan) {
  assert.equal(plan.synthetic, true);
  assert.equal(plan.usage_id, null);
  assert.equal(plan.report.status, "hold");
  assert.equal(plan.report.portfolio.annual_gross_cents, null);
  assert.deepEqual(plan.evidence, { sources: [], receipts: [] });
  assert.deepEqual(plan.inputs.portfolio.suppliers ?? [], []);
  assert.equal(plan.inputs.quantity, undefined);
  assert.equal(plan.inputs.returns, undefined);
  if (plan.sector === "spares") {
    const inputs = plan.inputs.spares;
    assert.equal(inputs.source, null);
    assert.deepEqual(inputs.plants, []);
    assert.deepEqual(inputs.cost, {
      quantity: 4, currency: "SAR", comparable: false,
      baseline_cents: null, price_cents: null, freight_cents: null, qualification_cents: null,
    });
    assert.equal(plan.report.sector.assumption_cost.break_even_each_cents, null);
    assert.equal(plan.report.sector.assumption_cost.scenario_difference_cents, null);
    assert.equal(plan.report.sector.scope_eligible, false);
  } else {
    const inputs = plan.inputs.tooling;
    assert.equal(inputs.bid, undefined);
    assert.equal(inputs.transfer, null);
    assert.equal(inputs.facility.status, "unknown");
    assert.deepEqual(inputs.evidence, []);
    assert(inputs.uses.every((use) => use.match === "missing" && !use.approved_fixtures.length));
    assert.equal(inputs.target_cents_per_pair, null);
    assert.equal(inputs.cost_cents_per_start, null);
    assert.equal(inputs.setup_cents_per_size, null);
    assert.equal(plan.report.sector.options[0].total_cents, null);
    assert.equal(plan.report.sector.options[0].fee_ceiling_cents, null);
  }
}

await checkWorkspace(async ({ p, team, open, by, link, button, txt, section, req, rec, view, clickFor, noClip }) => {
  const member = await open(team.editor, 390, 844);
  const form = (page) => page.getByRole("form", { name: "New simulation" });
  const endpoint = (row) => "/planning/scenarios/" + row.id;
  const version = (n) => member.getByRole("heading", { name: "Saved version " + n, exact: true });
  const back = member.locator("a.desk-back").filter({ hasText: "Planning" });
  const writes = [];
  member.on("request", (request) => {
    const target = new URL(request.url()).pathname;
    if (target.includes("/planning/") && request.method() !== "GET") writes.push(target);
  });

  async function start(page, sector) {
    await link(page, sector === "spares" ? "Plan spare parts" : "Plan footwear tooling").click();
    await form(page).waitFor();
    assert.equal(new URL(page.url()).search, "?new=" + sector);
    const fields = form(page).locator("input,select");
    rec(sector + " starts blank without any supplier or approval defaults",
      await fields.evaluateAll((nodes) => nodes.length > 10 && nodes.every((e) => !e.value))
      && !await form(page).locator("textarea").count());
  }

  async function fill(page, values) {
    for (const [key, value] of Object.entries(values)) {
      const field = form(page).locator('[name="' + key + '"]');
      if (await field.evaluate((el) => el.tagName === "SELECT")) await field.selectOption(String(value));
      else await field.fill(String(value));
    }
  }

  async function repair(key) {
    const before = writes.length;
    await button(member, "Preview simulation").click();
    await form(member).getByRole("alert").waitFor();
    const field = form(member).locator('[name="' + key + '"]');
    rec("Invalid " + key + " gets focus and prevents submission",
      writes.length === before && await field.evaluate((e) =>
        e === document.activeElement && e.getAttribute("aria-invalid") === "true"));
  }

  async function save(preview, name, prior) {
    const n = prior ? 2 : 1;
    const saved = prior
      ? await clickFor(member, "Save new version", endpoint(prior) + "/revisions", 201)
      : await clickFor(member, "Save scenario", "/planning/scenarios", 201);
    await version(n).waitFor();
    unpriced(saved);
    assert.equal(saved.title, name);
    assert.equal(saved.version, n);
    if (prior) {
      assert.equal(saved.id, prior.id);
      assert.notEqual(saved.result_sha256, prior.result_sha256);
    }
    assert.equal(saved.release_authorized, false);
    assert.equal(saved.can_review, false);
    assert.deepEqual(saved.pending_reviews, []);
    assert.deepEqual(saved.inputs, preview.inputs);
    assert.equal(saved.input_sha256, preview.input_sha256);
    assert.equal(saved.result_sha256, preview.result_sha256);
    assert.equal((await req(p, endpoint(saved).slice(1))).status, 404);
    rec(saved.sector + " version " + n + " matches the preview and stays private to its author",
      !await button(member, "Record scenario review").count()
      && await member.evaluate((marker) =>
        ![location.href, JSON.stringify(localStorage), JSON.stringify(sessionStorage)].some((s) =>
          s.includes(marker) || s.includes(encodeURIComponent(marker))), name));
    return saved;
  }

  async function reopen(saved) {
    await back.click();
    await link(member, saved.title + " · v" + saved.version).click();
    await version(saved.version).waitFor();
    await member.reload();
    await version(saved.version).waitFor();
    await member.getByRole("heading", { name: saved.title, exact: true }).waitFor();
    const replay = await clickFor(member, "Replay version " + saved.version, endpoint(saved) + "/replay");
    await txt(member, "Inputs and outputs match this saved version.").waitFor();
    rec(saved.sector + " replay restores version " + saved.version + " after a library reopen and reload",
      replay.matches && !replay.stale && replay.replayed_sha256 === saved.result_sha256);
  }

  let viewer;
  try {
    const [catalog] = await Promise.all([
      member.waitForResponse((r) => new URL(r.url()).pathname.endsWith("/planning/examples")),
      member.goto(path),
    ]);
    assert.equal(catalog.status(), 200);
    assert.deepEqual(await catalog.json(), []);
    await link(member, "Plan spare parts").waitFor();
    rec("Both full plans are available with every exercise disabled",
      await link(member, "Plan footwear tooling").isVisible()
      && !await member.locator("a[href*='?example='],a[href*='?exercise=']").count());
    await start(member, "spares");
    await repair("title");
    await fill(member, stock);
    await repair("confirmed");
    await noClip(member, 320, "rtl");
    await view(member, "full-stock-error-320");
    await fill(member, { confirmed: "yes" });
    const first = await clickFor(member, "Preview simulation", "/planning/preview");
    await button(member, "Save scenario").waitFor();
    unpriced(first);
    assert.deepEqual(first.report.sector.first_shortage, { day: 2, units: 2 });
    assert.equal((await req(member, "planning/scenarios")).data.scenarios.length, 0);
    rec("The confirmed issue produces a two-piece shortage without creating a saved record",
      writes.length === 1 && await member.getByText(/Short by 2 pieces on day 2/).isVisible());
    await noClip(member, 320, "rtl");
    await view(member, "full-stock-result-320");
    const saved = await save(first, stock.title);
    await noClip(member, 1440);
    await reopen(saved);
    assert.equal(await by(member, "Pieces on hand").inputValue(), "8");
    await by(member, "Pieces on hand").fill("9");
    rec("A pending stock edit blocks saving a stale calculation", await button(member, "Save new version").isDisabled());
    const adjusted = await clickFor(member, "Run scenario", "/planning/preview");
    assert.deepEqual(adjusted.report.sector.first_shortage, { day: 2, units: 1 });
    await txt(member, "Previous result").waitFor({ state: "hidden" });

    await section(member, "Scenario worksheets").click();
    const sheets = member.locator(".plan-sheets");
    const upload = (csv) => by(sheets, "Worksheet CSV").setInputFiles({
      name: "movements.csv", mimeType: "text/csv", buffer: Buffer.from(csv),
    });
    await upload("id,kind,day,quantity\r\nJob,issue,2,-9\r\n");
    await clickFor(member, "Preview worksheet", "/planning/worksheet", 422);
    await sheets.getByText(/confirmed or unconfirmed/).waitFor();
    rec("Missing confirmation leaves the file editable and the saved stock history untouched",
      await button(member, "Save new version").isDisabled()
      && (await req(member, endpoint(saved).slice(1))).data.result_sha256 === saved.result_sha256);
    const csv = "id,kind,day,quantity,confirmed\r\nProposed,receipt,1,40,no\r\nJob,issue,2,-9,yes\r\n";
    await upload(csv);
    const corrected = await clickFor(member, "Preview worksheet", "/planning/worksheet");
    await txt(sheets, "Stock movements · 2 rows · 2 unique").waitFor();
    assert.deepEqual(corrected.report.sector.first_shortage, { day: 2, units: 3 });
    assert.deepEqual(corrected.report.sector.ignored_unconfirmed, ["Proposed"]);
    assert.equal(corrected.report.worksheets.movements.file_sha256, createHash("sha256").update(csv).digest("hex"));
    const second = await save(corrected, stock.title, saved);
    await reopen(second);
    await link(member, "Previous version").click();
    await version(1).waitFor();
    const results = member.getByRole("region", { name: "Scenario results", exact: true });
    const held = results.getByRole("heading", { name: "Saved result is out of date", exact: true });
    await held.waitFor();
    const replay = await clickFor(member, "Replay version 1", endpoint(saved) + "/replay");
    assert.equal(replay.id, saved.id);
    assert.equal(replay.version, 1);
    assert.equal(replay.latest_version, 2);
    assert.equal(replay.input_sha256, saved.input_sha256);
    assert.equal(replay.replayed_sha256, saved.result_sha256);
    assert.deepEqual(replay.report.sector.first_shortage, { day: 2, units: 2 });
    assert(replay.matches && replay.stale && replay.status === "hold");
    await txt(member, "Inputs and outputs match this saved version. This result is still on hold.").waitFor();
    const latest = await req(member, endpoint(second).slice(1));
    assert.equal(latest.status, 200);
    assert.equal(latest.data.version, 2);
    assert.equal(latest.data.result_sha256, second.result_sha256);
    assert.deepEqual(latest.data.report.sector.first_shortage, { day: 2, units: 3 });
    assert.deepEqual(latest.data.report.sector.ignored_unconfirmed, ["Proposed"]);
    rec("The unconfirmed receipt cannot cover the shortage or rewrite the first version",
      !await button(member, "Save new version").count()
      && await by(member, "Pieces on hand").inputValue() === "8"
      && await held.isVisible()
      && await results.locator('[data-state="hold"]').first().isVisible()
      && !await member.getByText(/The saved reference is out of date/).count()
      && !await button(member, "Review packet").count()
      && !await button(results, "Result").count());
    await view(member, "full-stock-history-1440");
    await noClip(member, 320, "rtl");
    await button(member, "Results").click();
    await held.waitFor();
    await held.scrollIntoViewIfNeeded();
    await noClip(member, 320, "rtl");
    await view(member, "full-stock-history-320");
    await noClip(member, 1440);
    await back.click();

    await start(member, "tooling");
    await fill(member, { ...tooling, right_id: tooling.left_id });
    await repair("right_id");
    await fill(member, { right_id: tooling.right_id });
    await noClip(member, 1440);
    await view(member, "full-tooling-form-1440", true);
    const pairs = await clickFor(member, "Preview simulation", "/planning/preview");
    await button(member, "Save scenario").waitFor();
    unpriced(pairs);
    assert.deepEqual(pairs.report.sector.starts, { 38: 125 });
    assert.equal(pairs.report.portfolio.assignments.length, 0);
    await section(member, "Physical fixture and transfer").click();
    await member.getByText("No transfer record supplied. Receipt and inspection remain unverified.", { exact: true }).waitFor();
    await section(member, "Prepare a frozen estimate").click();
    rec("125 starts are visible without a fabricated price, order, transfer or equipment booking",
      await by(member, "Pilot order line").inputValue() === ""
      && (await member.getByRole("region", { name: "Scenario results" }).innerText()).includes("125"));
    await view(member, "full-tooling-preview-1440");
    const pairSaved = await save(pairs, tooling.title);
    await reopen(pairSaved);
    await section(member, "Shared schedule").click();
    await by(member, "Check material ready minute").fill("0");
    const ready = await clickFor(member, "Run scenario", "/planning/preview");
    assert.deepEqual(ready.report.portfolio.assignments.map((r) => [r.id, r.start, r.end]), [["Check", 5, 15]]);
    const revised = await save(ready, tooling.title, pairSaved);
    await reopen(revised);
    await noClip(member, 390);
    await button(member, "Results").click();
    await button(member, "Schedule").click();
    await txt(member, "Shared resources · portfolio").waitFor();
    await noClip(member, 390);
    await view(member, "full-tooling-schedule-390");
    const history = (await req(member, "planning/scenarios")).data.scenarios;
    rec("Only two private simulations exist, each with two explicit saves",
      history.length === 2 && history.every((row) => row.version === 2)
      && writes.filter((p) => p.endsWith("/planning/scenarios")).length === 2
      && writes.filter((p) => p.endsWith("/revisions")).length === 2
      && writes.every((p) => /\/(preview|worksheet|scenarios|revisions|replay)$/.test(p)));

    viewer = await open(team.viewer, 320, 740);
    await viewer.goto(path);
    await start(viewer, "spares");
    await fill(viewer, { ...stock, confirmed: "no" });
    const readOnly = await clickFor(viewer, "Preview simulation", "/planning/preview");
    unpriced(readOnly);
    assert.equal(readOnly.report.sector.first_shortage, null);
    await viewer.getByText(/Closing stock 5 pieces/).waitFor();
    rec("Viewers can preview but cannot save or read the member's simulations",
      !await button(viewer, "Save scenario").count()
      && (await req(viewer, "planning/scenarios")).data.scenarios.length === 0
      && (await req(viewer, endpoint(saved).slice(1))).status === 404);
    await noClip(viewer, 320);
    await view(viewer, "full-viewer-320");
  } catch (error) {
    await view(viewer ?? member, "full-failure").catch(() => {});
    throw error;
  } finally {
    await viewer?.context().close();
    await member.context().close();
  }
}, { practice: true });
