// Only called against the disposable conversion workspace after all unowned prices are checked.
import assert from "node:assert/strict";
import { expectedUnit, readSavedDecision } from "./first-cost.mjs";

const mill = "Haas VF-2";
const button = (scope, name) => scope.getByRole("button", { name, exact: true });

export function labelMachine(response, label) {
  const named = structuredClone(response);
  const matches = named.catalog.filter(item => item.name === mill);
  assert.equal(matches.length, 1);
  matches[0].name = label;
  return named;
}

export function checkComparison({ quantity, before, now, rows, machine, note, width, tickets }, expectedMachine = mill) {
  function quote(list) {
    const matching = list.filter(e => e.quantity === quantity && e.process === "cnc_3axis");
    assert.equal(matching.length, 1);
    return matching[0];
  }
  const a = quote(before);
  const b = quote(now);
  assert.equal(a.material, b.material);
  assert.notEqual(a.owned_in_house, true);
  assert.equal(b.owned_in_house, true);
  assert(b.unit_cost_usd > 0 && b.unit_cost_usd < a.unit_cost_usd);
  function expect(label, prior, current) {
    assert.deepEqual(rows.filter(row => row[0] === label), [[label, prior, current]]);
  }
  expect("Where it’s made", "Outside", expectedMachine);
  expect("3-axis milling, each", expectedUnit(a.unit_cost_usd), expectedUnit(b.unit_cost_usd));
  for (const [label, key] of [["Machine time", "machine_cost"], ["Labor", "labor_cost"]]) {
    const driver = e => expectedUnit(e.drivers.find(d => d.name === key)?.value);
    expect(label, driver(a), driver(b));
  }
  assert.equal(machine, expectedUnit(b.unit_cost_usd));
  assert.deepEqual(tickets, width > 1180
    ? [a, b].map(e => expectedUnit(e.unit_cost_usd) + " each")
    : [null, null]);
  assert(note.startsWith("Each part costs " + expectedUnit(a.unit_cost_usd - b.unit_cost_usd) + " less."));
  return b.unit_cost_usd;
}

export function checkRetainedPrice({ report, record, hash, writes }) {
  // The first request receives a missing receipt in the browser. Only its retry reaches the server.
  assert.deepEqual(writes, ["add", "recheck", "recheck"]);
  assert.equal(report.recheck.source, "kept");
  assert.equal(report.recheck.mesh_hash, hash);
  assert.equal(report.recheck.checks_used, 0);
  assert.equal(record.id, report.saved.id);
  assert.equal(record.mesh_hash, hash);
  assert.equal(record.is_public, false);
  assert.equal(record.result.material_class, "aluminum");
  // Private record reads mark unfinished blanks, with the original prices and drivers intact.
  const expected = report.estimates.map(row => row.finish_machining_excluded
    ? { ...row, route_complete: false, missing_operations: ["finish_machining"] } : row);
  assert.deepEqual(record.result.estimates, expected);
}

export function checkDecisionLayout({ tabs, selected, bottom, top, height }) {
  assert.deepEqual(tabs.map(t => t.label), ["Process", "Cost", "Specs", "In-house", "Decision"]);
  assert.equal(selected, "Decision");
  assert(bottom + 4 <= top, "Part navigation overlaps the saved decision");
  assert(top < height - 100 && top > 0, "The decision stays below the screen");
  for (const tab of tabs) {
    assert(tab.gutter >= 2 && tab.height >= 44 && tab.lines === 1 && tab.reachable, tab.label);
  }
}

async function checkDecision(page, frame, width) {
  await page.setViewportSize({ width, height: 780 });
  const answer = page.getByRole("complementary", { name: "The answer" });
  await answer.getByRole("radiogroup", { name: "Outcome" }).waitFor();
  const layout = await answer.evaluate(async sheet => {
    await document.fonts.ready;
    sheet.scrollIntoView({ block: "start", behavior: "instant" });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const nav = sheet.parentElement.querySelector("nav.dial");
    const tabs = [...nav.querySelectorAll("button")].map(button => {
      const box = button.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(button.firstChild);
      const text = range.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return { label: button.firstChild.textContent, lines: range.getClientRects().length, height: box.height,
        gutter: Math.min(text.left - box.left, box.right - text.right), reachable: button.contains(hit) };
    });
    return { width: innerWidth, height: innerHeight, tabs, bottom: nav.getBoundingClientRect().bottom,
      top: sheet.getBoundingClientRect().top, selected: nav.querySelector('[aria-pressed="true"]')?.firstChild.textContent };
  });
  await frame("machine-decision-" + width);
  checkDecisionLayout(layout);
  return layout;
}

export function checkOrderControls(layout, showingMachine = false) {
  const { width, height, left, right, choices, overflow, navOverlap, ticketOverlap, ticketWidth } = layout;
  assert.deepEqual(layout.toggleLines, [["Before", 1], ["Now", 1]]);
  if (width > 1180) {
    const { heading } = layout;
    assert.equal(heading.name, "Desk organizer — T-slot.stl");
    assert.equal(heading.clipped, false);
    assert(heading.toolGap >= 8, "Part tools cover the file name");
    assert.deepEqual(heading.actions, ["X-ray", "Orientation", "Fit in assembly", "Share", "Export PDF", "Delete"]);
    if (showingMachine) assert(heading.modelGap > 0, "Part tools cover the enlarged model");
  }
  if (showingMachine && width > 1180) {
    assert.deepEqual(layout.dimensions.map(([label]) => label), ["406.4 mm", "762 mm", "508 mm"]);
    assert(layout.dimensions.every(([, gap]) => gap >= 0), "The price covers a machine dimension");
  }
  assert.deepEqual(choices.map(c => c.label), ["1", "100", "1,000", "2,000", "5,000", "10,000"]);
  assert(overflow <= 1, "The sheet scrolls sideways");
  assert(navOverlap <= 1, "Part navigation overlaps the answer");
  assert(width <= 1180 || ticketWidth > 0, "The desktop price is missing");
  if (width > 1180) assert.equal(layout.amountLines, 1, "Keep the entire price on one line");
  assert(ticketOverlap <= 1, "The sheet covers the price");
  for (const c of choices) {
    assert(c.left >= Math.max(0, left) - 1 && c.right <= Math.min(width, right) + 1 && c.right > c.left, c.label);
    assert(c.top >= 0 && c.bottom <= height && c.bottom - c.top >= 44 && c.reachable, c.label);
  }
}

async function checkPicker(sizes, showingMachine = false) {
  const layout = await sizes.evaluate(async group => {
    await document.fonts.ready;
    group.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const sheet = group.closest("aside");
    const panel = sheet.getBoundingClientRect();
    const { left, right } = group.parentElement.getBoundingClientRect();
    const nav = sheet.parentElement.querySelector("nav.dial").getBoundingClientRect();
    const card = sheet.parentElement.querySelector(".nb-tk");
    const ticket = card?.getBoundingClientRect();
    const price = card?.querySelector(".big");
    let amountLines = 0;
    if (ticket?.width) {
      // The unit can wrap. Splitting the last digit changes the price a person reads.
      const amount = document.createRange();
      amount.setStart(price.firstChild, 0);
      amount.setEnd(price.firstChild, price.firstChild.textContent.split(" ")[0].length);
      amountLines = amount.getClientRects().length;
    }
    const toggleLines = [...sheet.querySelectorAll(".row1 .seg button")].map(b => {
      const range = document.createRange();
      range.selectNodeContents(b);
      return [b.textContent.trim(), range.getClientRects().length];
    });
    let heading = null;
    if (innerWidth > 1180) {
      const stage = sheet.parentElement.querySelector(".stage");
      const title = stage.querySelector(".hud h1");
      const tools = stage.querySelector(".ptools");
      const bar = tools.getBoundingClientRect();
      const model = stage.querySelector(".layer:not(.off) .shopdraw circle")?.getBoundingClientRect();
      heading = {
        name: title.innerText,
        clipped: title.clientWidth === 0 || title.scrollWidth > title.clientWidth,
        toolGap: bar.left - title.getBoundingClientRect().right,
        modelGap: model ? model.top - bar.bottom : null,
        actions: [...tools.querySelectorAll("button, a")].map(action => {
          const box = action.getBoundingClientRect();
          const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return action.contains(hit) ? action.innerText : null;
        }),
      };
    }
    const markers = sheet.parentElement.querySelectorAll(".layer:not(.off) .shopdraw > .num");
    const dimensions = ticket?.width ? [...markers].map(el => [
      el.textContent.trim(), ticket.left - el.getBoundingClientRect().right,
    ]) : [];
    const choices = [...group.querySelectorAll("button")].map(b => {
      const { left, right, top, bottom } = b.getBoundingClientRect();
      const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
      return { label: b.textContent.trim(), left, right, top, bottom, reachable: b.contains(hit) };
    });
    const panes = [sheet, group, ...sheet.querySelectorAll(".top, .scroll, .cr, .mr, .lead, .seg button")];
    return {
      width: innerWidth, height: innerHeight, left, right, choices, toggleLines, dimensions, heading,
      overflow: Math.max(...panes.map(el => el.scrollWidth - el.clientWidth)),
      navOverlap: innerWidth <= 900 ? nav.bottom - panel.top : 0,
      ticketWidth: ticket?.width ?? 0,
      ticketPrice: ticket?.width ? price.innerText : null, amountLines,
      ticketOverlap: ticket?.width ? ticket.right - panel.left : 0,
    };
  });
  checkOrderControls(layout, showingMachine);
  return layout;
}

export async function checkMachineChange({ page, base, metal, proof, frame, fits }) {
  assert.equal(process.env.GITHUB_ACTIONS, "true");
  assert.equal(base, "http://localhost:3000");
  assert.equal(new URL(process.env.DATABASE_URL).hostname, "localhost");
  assert.equal(new URL(page.url()).origin, base);

  proof.current = "Add one machine to the retained aluminum part";
  const part = "/app/part/" + metal.hash;
  const recheck = base + "/api/proxy/parts/" + metal.hash + "/recheck";
  const starting = new URLSearchParams({ record: metal.id, lens: "make", qty: "100", shop: "add" });
  await page.setViewportSize({ width: 1280, height: 900 });
  // Stress a long label on pull requests. After merge, verify the untouched catalog and capture ordinary use.
  const stress = process.env.GITHUB_EVENT_NAME !== "push";
  const label = stress ? "Haas VF-2 · 台中 · ورشة ٤ · CNCMILL2026LINE03STATION027" : mill;
  const catalog = base + "/api/proxy/machine-inventory/catalog";
  const tagMill = async route => {
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    await route.fulfill({ response, json: labelMachine(await response.json(), label) });
  };
  if (stress) await page.route(catalog, tagMill);
  const response = await page.goto(base + part + "?" + starting, { waitUntil: "domcontentloaded" });
  assert.equal(response.status(), 200);
  await page.locator("a.src.s-file").filter({ hasText: "Review uses" }).waitFor({ state: "attached" });
  await page.locator(".src.s-file").filter({ hasText: "Source file kept with the record" }).waitFor({ state: "attached" });
  const dialog = page.getByRole("dialog", { name: "Make it about your shop" });
  const find = dialog.getByRole("searchbox", { name: "Find your machines" });
  await find.fill(mill);
  const choice = dialog.locator("button.co").filter({ has: page.getByText(label, { exact: true }) });
  await choice.click();
  if (stress) await page.unroute(catalog, tagMill);
  const materials = dialog.getByRole("group", { name: "Materials the " + label + " cuts" });
  await materials.getByRole("button", { name: "Aluminum", pressed: true }).waitFor();
  await fits();
  await frame("machine-add-1280");

  // Save once. Suppress the first answer without posting a recheck to the server.
  proof.current = "A missing recheck receipt keeps the old record and offers a retry";
  const inventory = base + "/api/proxy/machine-inventory";
  const writes = [];
  const trackWrite = request => {
    if (request.method() !== "POST") return;
    const { pathname } = new URL(request.url());
    if (request.url() === inventory) writes.push("add");
    if (pathname.endsWith("/recheck")) writes.push("recheck");
    if (/^\/api\/proxy\/(?:validate|checks)(?:\/|$)/.test(pathname) ||
        request.headers()["content-type"]?.startsWith("multipart/form-data")) writes.push("upload");
  };
  page.on("request", trackWrite);
  await page.route(recheck + "**", route => route.fulfill({ json: { saved: null } }), { times: 1 });
  const [created] = await Promise.all([
    page.waitForResponse(r => r.url() === inventory && r.request().method() === "POST"),
    button(dialog, "Re-check this part").click(),
  ]);
  assert(created.ok());
  const failed = page.locator("aside.nb-aha").filter({ has: page.getByRole("alert") });
  await failed.getByRole("alert").filter({ hasText: "confirm a saved price" }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("record"), metal.id);
  await frame("machine-missing-1280");

  proof.current = "Retry the retained part on the saved mill without another upload or check";
  const [priced] = await Promise.all([
    page.waitForResponse(r => r.url().startsWith(recheck + "?") && r.request().method() === "POST", { timeout: 90_000 }),
    button(failed, "Re-check again").click(),
  ]);
  assert(priced.ok());
  const query = new URL(priced.url()).searchParams;
  assert.equal(query.get("material_class"), "aluminum");
  assert.deepEqual(query.getAll("owned_processes"), ["cnc_3axis"]);
  let report = await priced.json();
  await page.waitForURL(u => u.origin === base && u.pathname === part && u.searchParams.has("record") &&
    u.searchParams.get("record") !== metal.id, { timeout: 90_000 });
  if (priced.status() === 202) {
    const job = await page.context().request.get(base + "/api/proxy/checks/" + encodeURIComponent(report.check_id));
    assert.equal(job.status(), 200);
    report = (await job.json()).result;
  }
  const id = report.saved?.id;
  assert(id && id !== metal.id);
  assert.equal(new URL(page.url()).searchParams.get("record"), id);
  const record = await readSavedDecision(page.context().request, base, id);
  checkRetainedPrice({ report, record, hash: metal.hash, writes });
  assert.equal(record.result.verification.inventory_declared, true);
  const fit = record.result.verification.per_route.cnc_3axis;
  assert.equal(fit.best_machine, label);
  assert(fit.machines_evaluated > 0);
  const sheet = page.locator('aside.nb-aha[aria-label="The answer"]');
  const toggle = sheet.getByRole("group", { name: "Compare" });
  const sizes = sheet.getByRole("group", { name: "Quantity" });
  const machine = sheet.locator("button.mr").filter({ hasText: label });
  const evidence = [];
  const desktopCards = [];
  for (const [width, quantity] of [[1280, 100], [320, 10000], [390, 100]]) {
    proof.current = "Compare the saved machine and outside prices at " + quantity + " on " + width;
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 780 });
    const size = quantity.toLocaleString("en-US");
    const opened = await checkPicker(sizes);
    await button(sizes, size).click();
    await sizes.getByRole("button", { name: size, exact: true, pressed: true }).waitFor();
    await button(toggle, "Before").click();
    await sheet.getByText("First check", { exact: true }).waitFor();
    await machine.waitFor({ state: "hidden" });
    const before = await checkPicker(sizes);
    await frame("machine-before-" + width);
    await button(toggle, "Now").click();
    await machine.waitFor();
    assert.equal(await sheet.locator(".lead em").textContent(), label);
    const now = await checkPicker(sizes, true);
    await fits();
    await frame("machine-now-" + width);
    await sheet.locator(".nb-cmp").scrollIntoViewIfNeeded();
    await frame("machine-lines-" + width);
    const rows = await sheet.locator(".nb-cmp .cr:not(.hd)").evaluateAll(list =>
      list.map(row => [".k", ".b.num", ".a.num"].map(key => row.querySelector(key).firstChild.textContent.trim())));
    const each = checkComparison({ width, quantity, rows, tickets: [before.ticketPrice, now.ticketPrice],
      machine: await machine.locator(".c.num").innerText(),
      note: await sheet.locator(".nb-fine").innerText(), before: metal.estimates, now: record.result.estimates }, label);
    evidence.push({ width, quantity, each, controls: { opened, before, now } });
    if (width === 1280) {
      for (const edge of [1181, 1440]) {
        proof.current = "Check the card and all three dimensions at " + edge;
        await page.setViewportSize({ width: edge, height: 900 });
        const view = await checkPicker(sizes, true);
        assert.equal(view.width, edge);
        assert.equal(view.ticketPrice, now.ticketPrice);
        await fits();
        await frame("machine-card-" + edge);
        desktopCards.push(view);
      }
    }
  }

  proof.current = "Leave the comparison and reopen the same private result";
  await button(sheet, "Next steps").click();
  await button(sheet, "Back to the answer").click();
  await button(sheet, "Decide").click();
  await sheet.waitFor({ state: "hidden" });
  await page.waitForURL(u => u.pathname === part && u.searchParams.get("lens") === "decide" && u.searchParams.get("record") === id);
  const [reopened] = await Promise.all([
    page.waitForResponse(base + "/api/proxy/cost-decisions/" + id),
    page.reload({ waitUntil: "domcontentloaded" }),
  ]);
  assert.equal(reopened.status(), 200);
  await page.getByRole("navigation", { name: "Questions about this part" }).getByRole("button", { name: /^Decision/ }).waitFor();
  assert.deepEqual(new URL(page.url()).searchParams.getAll("record"), [id]);
  assert.equal(await page.locator("aside.nb-aha").count(), 0);
  page.off("request", trackWrite);
  assert.deepEqual(writes, ["add", "recheck", "recheck"]);
  await fits();
  const decisions = [];
  for (const width of [320, 390]) decisions.push(await checkDecision(page, frame, width));
  proof.checks.push({ name: proof.current, machineComparisons: evidence, desktopCards, decisions, catalogLabel: label, missingReceiptKeptOriginal: true,
    checksUsed: report.recheck.checks_used, savedMachines: writes.filter(w => w === "add").length,
    uploads: writes.filter(w => w === "upload").length, samePart: true, reopened: true });
  await checkAnnualSelection(page, base, record, frame, fits, proof);
}

// The price of 1,000 parts cannot be inferred from the 100-part rate.
export function checkAnnualQuote(text, estimates, quantity) {
  const matches = estimates.filter(e => e.quantity === quantity && e.owned_in_house && e.process === "cnc_3axis");
  assert.equal(matches.length, 1);
  const cost = matches[0].unit_cost_usd;
  assert(cost > 0 && cost < 98);
  assert(text.includes(`at ${expectedUnit(cost)} each saves ${expectedUnit(100 - cost)} each`));
  if (quantity !== 1000) return assert(!text.includes("a year"));
  const yearly = (100 - cost) * quantity;
  const total = yearly.toLocaleString("en-US", { style: "currency", currency: "USD" });
  assert(text.endsWith(`${total} a year for 1,000 parts.`));
}

async function checkAnnualSelection(page, base, record, frame, fits, proof) {
  proof.current = "Compare an order of 100 with the declared demand of 1,000";
  const context = base + "/api/proxy/part-context/" + record.mesh_hash;
  const previous = page.url();
  const selected = new URL(previous);
  selected.searchParams.set("qty", "100");
  const trial = async route => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    const stored = await response.json();
    assert.equal(stored.buy_price.usd_each, 6.2);
    await route.fulfill({ response, json: { ...stored, annual_volume: 1000, resolved_annual_volume: 1000,
      buy_price: { price_usd: 200, per: 2, usd_each: 100, source: "you" } } });
  };
  await page.route(context, trial);
  try {
    await page.setViewportSize({ width: 320, height: 900 });
    await page.goto(selected.href, { waitUntil: "domcontentloaded" });
    const show = button(page, "Show 1,000");
    const comparison = page.locator(".bp-cmp");
    await show.waitFor();
    await comparison.waitFor();
    checkAnnualQuote(await comparison.innerText(), record.result.estimates, 100);
    await comparison.evaluate(el => el.scrollIntoView({ block: "center" }));
    await fits();
    await frame("annual-before-320");
    await show.click();
    await comparison.filter({ hasText: "a year for 1,000 parts" }).waitFor();
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      checkAnnualQuote(await comparison.innerText(), record.result.estimates, 1000);
      await comparison.evaluate(el => el.scrollIntoView({ block: "center" }));
      await fits();
      await frame("annual-matched-" + width);
    }
  } finally {
    await page.unroute(context, trial);
  }
  await page.goto(previous, { waitUntil: "domcontentloaded" });
  await page.locator(".bp-head").getByText("$12.40 per 2 ($6.20 each) · you entered it", { exact: true }).waitFor();
  proof.checks.push({ name: proof.current, displayOnly: true, annualAt: 1000, withheldAt: 100, originalRestored: true });
}
