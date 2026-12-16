// The ordinary app must work with every exercise switch off. Use a fresh, non-admin account.
import assert from "node:assert/strict";
import { checkWorkspace } from "./workspace-browser.mjs";

const path = "/app/decisions/planning";
const endpoint = "/planning/quantity-check";

await checkWorkspace(async (tools) => {
  const { open, team, dir } = tools;
  for (const [role, account, width, height, check] of [
    ["member", team.editor, 390, 844, checkMember],
    ["viewer", team.viewer, 320, 740, checkViewer],
  ]) {
    const page = await open(account, width, height);
    const preview = request => request.method() === "POST" && new URL(request.url()).pathname.endsWith("/planning/preview");
    const trace = { sent: 0, responses: [] };
    page.on("request", r => { if (preview(r)) trace.sent++; });
    page.on("response", r => { if (preview(r.request())) trace.responses.push(r.status()); });
    try {
      await check(page, tools);
    } catch (error) {
      console.error(role, "preview requests and HTTP statuses", trace);
      if (new URL(page.url()).pathname.startsWith("/app/decisions")) {
        await page.screenshot({
          path: dir + "/" + role + "-failure.png",
          fullPage: true,
          mask: [page.locator('input[type="email"],input[type="password"],input[autocomplete="one-time-code"]')],
        }).catch(() => console.error(role, "frame unavailable"));
      }
      throw error;
    }
    await page.context().close();
  }
});

async function checkMember(member, { p, button, by, link, req, view, rec, clickFor, noClip }) {
  const writes = [];
  member.on("request", (request) => {
    const target = new URL(request.url()).pathname;
    if (target.includes("/planning/") && request.method() !== "GET") writes.push(target);
  });
  await member.goto("/app/decisions");
  await link(member, "Check quantities").waitFor();
  await view(member, "entry", true);
  const [catalog] = await Promise.all([
    member.waitForResponse(r => new URL(r.url()).pathname.endsWith("/planning/examples")),
    link(member, "Check quantities").click(),
  ]);
  assert.equal(new URL(member.url()).pathname, path);
  assert.equal(catalog.status(), 200);
  assert.deepEqual(await catalog.json(), []);
  const panel = member.getByRole("region", { name: "Check quantities", exact: true });
  const status = panel.getByRole("status");
  const mode = panel.getByRole("combobox", { name: "Calculation", exact: true });
  const send = button(panel, "Check quantities");
  await send.waitFor();
  await member.getByRole("navigation", {name:"Scenario library"}).waitFor();
  rec("One click reaches blank quantities without a training invitation",
    !await member.locator("a[href*='?example='],a[href*='?exercise=']").count()
    && !await member.getByText(/supplied numbers|try spare parts|planning exercises|synthetic example/i).count()
    && await panel.locator("input").evaluateAll(fields => fields.length === 3 && fields.every(field => !field.value)));
  for (const suffix of ["samples/spares", "samples/tooling", "examples/spares-replay?calculate=true"]) {
    const res = await req(member, "planning/" + suffix);
    rec("Direct exercise route unavailable outside the workshop " + suffix, res.status === 404);
  }
  await view(member, "ordinary-empty-390", true);

  await send.click();
  await panel.getByRole("alert").waitFor();
  rec("Blank counts do not silently become zeros", writes.length === 0 && !await status.count());
  await by(panel, "Pieces on hand").fill("10");
  await by(panel, "Reserved pieces").fill("2");
  await by(panel, "Additional demand").fill("11");
  const stock = await clickFor(member, "Check quantities", endpoint);
  await status.waitFor();
  assert.deepEqual(stock, {kind:"stock", result:{available:8, gap:3}});
  rec("Stock reports three missing pieces", await status.innerText() === "8 pieces available. 3 pieces short.");
  await noClip(member, 320);
  await view(member, "ordinary-stock-320", true);
  await mode.selectOption("pairs");
  await by(panel, "Usable pairs needed").fill("61");
  await by(panel, "Expected yield (%)").fill("90");
  const pairs = await clickFor(member, "Check quantities", endpoint);
  await status.waitFor();
  assert.deepEqual(pairs, {kind:"pairs", result:{starts:68, short_starts:null}});
  rec("Unknown capacity stays unknown", await status.innerText() === "68 starts needed. Capacity unknown.");
  await by(panel, "Available starts (optional)").fill("65");
  rec("Editing clears the previous answer", !await status.count());
  const limited = await clickFor(member, "Check quantities", endpoint);
  await status.waitFor();
  assert.deepEqual(limited, {kind:"pairs", result:{starts:68, short_starts:3}});
  rec("Provided capacity leaves three starts to find", await status.innerText() === "68 starts needed. 3 starts over capacity.");
  await noClip(member, 1440);
  await view(member, "ordinary-pairs-1440", true);
  await button(panel, "Clear quantities").click();
  await mode.selectOption("stock");
  rec("Clearing also drops the inactive draft",
    !await status.count() && await panel.locator("input").evaluateAll(fields => fields.length === 3 && fields.every(f => !f.value)));
  const history = await req(member, "planning/scenarios?offset=0&limit=25");
  rec("Only the three requested calculations ran and no scenario was saved",
    writes.length === 3 && writes.every(p => p.endsWith(endpoint)) &&
    history.status === 200 && history.data.scenarios.length === 0);

  const title = "支架 / قطعة " + "M".repeat(94);
  const savedLabel = version => member.getByRole("heading", { name: "Saved version " + version, exact: true });
  const entered = new Map();
  const fill = async (name, value) => {
    await by(panel, name).fill(String(value));
    entered.set(name, String(value));
  };
  const typeFocused = async (name, value) => {
    rec(name + " receives keyboard focus", await by(panel, name).evaluate(el => el === document.activeElement));
    await member.keyboard.type(String(value));
    entered.set(name, String(value));
  };
  const retained = async () => {
    for (const [name, value] of entered) {
      if (await by(panel, name).inputValue() !== value) return false;
    }
    return true;
  };
  const scenarioName = by(panel, "Scenario name");
  const back = member.locator("a.desk-back").filter({hasText:"Planning"});
  const save = async (name, kind, current) => {
    await scenarioName.fill(name);
    const saved = await clickFor(member, "Save scenario", "/planning/scenarios", 201);
    assert.equal(saved.version, 1);
    assert.equal(saved.quantity_kind, kind);
    assert.deepEqual(saved.report.sector.result, current);
    assert.equal(saved.title, name);
    assert.equal(saved.usage_id, null);
    assert.equal(saved.report.status, "hold");
    assert.equal(saved.report.portfolio, null);
    assert.equal(saved.report.sector.scope_eligible, false);
    assert.deepEqual(Object.keys(saved.inputs), ["quantity"]);
    assert.equal(saved.pending_reviews.length, 0);
    await savedLabel(1).waitFor();
    await member.getByRole("heading", {name, exact:true}).waitFor();
    rec("Saved " + kind + " is unpriced and has no approval controls",
      await member.getByText(/Cost unknown\. No prices entered\./).isVisible()
      && !await member.getByRole("button", {name:/review|approv|release|order|qualif/i}).count());
    const denied = await req(p, "planning/scenarios/" + saved.id);
    rec("Organization owner cannot read another member's private " + kind + " calculation", denied.status === 404);
    return saved;
  };
  await noClip(member, 390);
  await fill("Pieces on hand", 10);
  await fill("Reserved pieces", 2);
  await fill("Additional demand", 4);
  await button(panel, "Add a day").click();
  await typeFocused("Day 1 offset", 10);
  await member.keyboard.press("Tab");
  await typeFocused("Day 1 confirmed receipts", 0);
  await fill("Day 1 additional demand", 5);
  await fill("Day 1 unconfirmed receipts (optional)", 100);
  await button(panel, "Add a day").click();
  await typeFocused("Day 2 offset", 12);
  await fill("Day 2 confirmed receipts", 8);
  await send.click();
  await panel.getByRole("alert").waitFor();
  rec("Missing daily demand blocks preview and preserves both days",
    writes.length === 3 && await retained() && await by(panel, "Day 2 additional demand").inputValue() === ""
    && (await panel.getByRole("alert").innerText()).includes("Day 2 additional demand"));
  await typeFocused("Day 2 additional demand", 0);
  rec("An explicit zero repairs the missing demand without changing other counts",
    await retained() && !await panel.getByRole("alert").count()
    && await by(panel, "Day 2 unconfirmed receipts (optional)").inputValue() === "");
  await view(member, "member-stock-before-preview", true);
  const projection = await clickFor(member, "Check quantities", "/planning/preview");
  assert.deepEqual(projection.inputs.quantity, {
    kind: "stock", on_hand: 10, reserved: 2, demand: 4,
    schedule: [
      { day: 10, confirmed_receipts: 0, additional_demand: 5, unconfirmed_receipts: 100 },
      { day: 12, confirmed_receipts: 8, additional_demand: 0 },
    ],
  });
  const expected = {
    available:8, gap:0, first_shortage_day:10, closing_balance:7,
    timeline:[{day:10,balance:-1,gap:1},{day:12,balance:7,gap:0}],
  };
  assert.deepEqual(projection.report.sector.result, expected);
  const daily = member.getByRole("region", { name:"Stock by day", exact:true });
  await daily.waitFor();
  await view(member, "member-stock-after-preview", true);
  rec("A late receipt and an unconfirmed receipt leave a visible day 10 shortage",
    /day 10\b/i.test(await daily.innerText()) && (await daily.innerText()).includes("7"));
  const saved = await save(title, "stock", expected);
  rec("A private stock version matches the submitted preview",
    saved.input_sha256 === projection.input_sha256 && saved.result_sha256 === projection.result_sha256);
  await noClip(member, 320, "rtl");
  await view(member, "stock-saved-320", true);
  await back.click();
  await link(member, title + " · v1").click();
  await savedLabel(1).waitFor();
  await member.reload();
  await daily.waitFor();
  rec("Reopening restores the member's day 10 assumptions",
    await retained() && await by(panel, "Day 2 unconfirmed receipts (optional)").inputValue() === "");
  const endpointFor = row => "/planning/scenarios/" + row.id;
  const replay = await clickFor(member, "Replay version 1", endpointFor(saved) + "/replay");
  await member.getByText("Replay matches saved version 1.", {exact:true}).waitFor();
  rec("A replay uses the original result", replay.matches && replay.replayed_sha256 === saved.result_sha256);
  await fill("Day 1 confirmed receipts", 1);
  rec("Editing a receipt clears the previous schedule", !await status.count() && !await daily.count());
  rec("Correcting one receipt preserves the rest of the schedule", await retained());
  await view(member, "member-correction-before-preview", true);
  const corrected = await clickFor(member, "Check quantities", "/planning/preview");
  assert.equal(corrected.report.sector.result.first_shortage_day, null);
  assert.equal(corrected.report.sector.result.closing_balance, 8);
  const second = await clickFor(member, "Save new version", endpointFor(saved) + "/revisions", 201);
  assert.equal(second.version, 2);
  assert.equal(second.id, saved.id);
  assert.equal(corrected.result_sha256, second.result_sha256);
  assert.notEqual(saved.result_sha256, second.result_sha256);
  const comparison = member.getByRole("region", {name:"Version comparison", exact:true});
  await comparison.waitFor();
  const readback = await comparison.innerText();
  rec("Comparison shows both projected balances and the exact day 10 receipt change",
    ["Version 1", "Version 2", "First shortage on day 10. Closing balance 7.",
      "No shortage on the entered days. Closing balance 8.",
      "Day 10 confirmed receipts changed from 0 to 1."].every(text => readback.includes(text)));
  await noClip(member, 1440);
  await view(member, "stock-version-1440", true);
  await link(member, "Previous version").click();
  await savedLabel(1).waitFor();
  rec("Prior assumptions stay read-only", !await panel.count() && !await button(member, "Save new version").count());
  await link(member, "Latest version").click();
  await savedLabel(2).waitFor();
  await back.click();
  await link(member, title + " · v2").waitFor();
  await mode.selectOption("pairs");
  entered.clear();
  await fill("Usable pairs needed", 61);
  await fill("Expected yield (%)", 90);
  await button(panel, "Use shift time").click();
  await typeFocused("Shift minutes", 390);
  await member.keyboard.press("Tab");
  await typeFocused("Setup minutes", 13);
  await fill("Minutes per start", 6);
  rec("All entered shift times and quantities are intact before preview", await retained());
  await view(member, "member-shift-before-preview", true);
  const shifted = await clickFor(member, "Check quantities", "/planning/preview");
  const plan = {starts:68, shift_capacity:62, short_starts:6};
  assert.deepEqual(shifted.report.sector.result, plan);
  const capacity = member.getByRole("region", {name:"Shift capacity",exact:true});
  await capacity.waitFor();
  rec("Only 62 whole starts fit after setup", (await capacity.innerText()).includes("62")
    && await status.innerText() === "68 starts needed. 6 starts over capacity.");
  const pairSave = await save("Right and left · 42", "pairs", plan);
  await member.reload();
  await capacity.waitFor();
  await noClip(member, 390);
  await view(member, "shift-saved-390", true);
  const refreshed = await req(member, "planning/scenarios/" + pairSave.id);
  rec("Shift capacity survives reload without creating a price",
    refreshed.data.result_sha256 === pairSave.result_sha256 && refreshed.data.report.status === "hold"
    && await retained());
  const list = await req(member, "planning/scenarios");
  assert.deepEqual(list.data.scenarios.map(row => row.version).sort(), [1,2]);
  // Match exact actions. The word "preview" also contains "review".
  const expectedWrites = [
    endpoint, endpoint, endpoint,
    "/planning/preview", "/planning/scenarios", endpointFor(saved) + "/replay",
    "/planning/preview", endpointFor(saved) + "/revisions",
    "/planning/preview", "/planning/scenarios",
  ];
  rec("Two scenarios with three saved versions and no extra writes",
    writes.length === expectedWrites.length && writes.every((url, index) => url.endsWith(expectedWrites[index])));
}

async function checkViewer(viewer, { button, by, req, rec, clickFor }) {
  await viewer.goto(path);
  const readonly = viewer.getByRole("region", {name:"Check quantities",exact:true});
  for (const name of ["Pieces on hand", "Reserved pieces", "Additional demand"]) await by(readonly, name).fill("0");
  await clickFor(viewer, "Check quantities", endpoint);
  await readonly.getByRole("status").waitFor();
  rec("A viewer can check a known zero but cannot save or see private scenarios",
    !await button(viewer, "Save scenario").count() && !await by(readonly, "Scenario name").count()
    && (await req(viewer, "planning/scenarios")).data.scenarios.length === 0);
}
