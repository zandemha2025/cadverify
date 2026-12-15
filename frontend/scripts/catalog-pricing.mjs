// Exercise display-only catalog fixtures and follow the review link to a real disposable record.
import assert from "node:assert/strict";
import { disposable } from "./workspace-privacy.mjs";

export function catalogFixture(metal, signedId, stress = true) {
  assert(signedId && signedId !== metal.id, "Review must open the signed recheck");
  const mill = { machine: stress ? "Mill 3 · 台中 · ورشة ٤" : "Mill 3", process: "cnc_3axis", owned: true };
  const common = {
    status: "completed", listed: true, quantity_source: "list", material: { name: "6061-T6 Aluminum" },
    hours_each: null, hours_total: null, mass_kg_total: null, price_withheld: null,
  };
  const rows = [
    {
      ...common, item_id: "spacer", filename: "Spacer.step", bucket: "in_house", quantity: 100000,
      route: mill, unit_cost_usd: 0.004, total_cost_usd: 400,
      make: { ...mill, unit_cost_usd: 0.004 }, buy: { unit_cost_usd: 0.025, source: "parts_list" },
      current_price: { usd_each: 0.025, source: "parts_list", text: "$2.50 per 100", lot: { price_usd: 2.5, per: 100 } },
      saving: { each: 0.021, total: 2100, vs: "parts_list" }, saved_list_price_differs: true,
    },
    {
      ...common, item_id: "tab", filename: "Tab.step", bucket: "outside", quantity: 7, tie: true,
      route: { owned: false }, unit_cost_usd: 0.02, total_cost_usd: 0.14,
      make: { ...mill, unit_cost_usd: 0.015 }, buy: { unit_cost_usd: 0.02, source: "you" },
      current_price: { usd_each: 0.02, source: "you", text: "$0.02 each" }, reason: "Within one cent of what you pay",
    },
    {
      ...common, item_id: "organizer", filename: "Desk organizer — T-slot.stl", bucket: "not_sorted", quantity: 100,
      part_key: metal.hash, cost_decision_id: signedId, unit_cost_usd: null, total_cost_usd: null,
      price_withheld: "No complete price", current_price: null, saved_list_price_differs: true, outcome: "supplier",
      signoff: { by: "Test reviewer", stale: true, stale_reason: "supplier_basis_changed" },
    },
  ];
  return {
    batch_id: metal.id, status: "completed", free: true, name: "Spacer assembly", has_list: true, files: 3, quantity: 100,
    machines: [{ name: mill.machine, process: mill.process }], rows, unmatched: [],
    parts_list: { name: "Spacer assembly.csv", rows: 3, matched: 3, unmatched: 0 },
    answer: { parts: 3, make: 1, buy: 1, ties: 1, not_sorted: 1, undecided: 1, cant_make: 0, not_checked: 0,
      new_machine: 0, checking: 0, with_price: 2, saving_usd: 2100, saving_parts: 1, make_without_price: 0, make_cost_usd: 400 },
    totals: { in_house: { parts: 1, cost_usd: 400, cost_parts: 1 }, outside: { parts: 1, cost_usd: 0.14, cost_parts: 1 }, not_sorted: { parts: 1 } },
  };
}

export function assertCatalogOrder(record, hash, signedId) {
  assert.equal(record.id, signedId);
  assert.equal(record.mesh_hash, hash);
  assert.equal(record.user_disposition, "supplier");
  assert.deepEqual(record.disposition_basis, { supplier: true, quantity: 100, usd_each: 6.2, price_source: "you",
    lot: { price_usd: 12.4, per: 2 }, order_usd: "620.00" });
  assert.equal(record.approval_status, "approved");
  assert(record.approved_at && record.signoff?.by);
  assert.equal(record.signoff.at, record.approved_at);
  assert.equal(record.signoff.stale, false);
  assert(!record.is_stale && !record.supplier_basis_changed);
}

// Only the organizer has a saved part. The other two rows exist solely on this board.
export function catalogAccuracy(empty, hash, batchId) {
  assert.deepEqual(empty.scope, { part: hash, run: null });
  assert.deepEqual(empty.rows, []);
  assert.equal(empty.summary.parts, 0);
  assert.equal(empty.summary.actuals, 0);
  return { ...empty, scope: { part: null, run: batchId } };
}

async function centerEvidence(target) {
  await target.waitFor();
  const visible = await target.evaluate(async el => {
    await document.fonts.ready;
    el.scrollIntoView({ block: "center", behavior: "instant" });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const box = el.getBoundingClientRect();
    return box.top >= 0 && box.bottom <= innerHeight && [0.1, 0.5, 0.9].every(y =>
      el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + y * box.height)));
  });
  assert(visible, "The catalog evidence is covered or outside the viewport");
}

export async function checkCatalogPricing({ page, base, metal, frame, fits, proof }) {
  assert(base === "http://localhost:3000" && disposable(process.env));
  proof.current = "Open the catalog with the supplier order just approved";
  const current = new URL(page.url());
  assert.equal(current.origin, base);
  const signedId = current.pathname.match(/^\/app\/parts\/records\/([A-Za-z0-9]+)\/?$/)?.[1];
  const board = catalogFixture(metal, signedId, process.env.GITHUB_EVENT_NAME !== "push");
  const batch = base + "/api/proxy/batch/" + board.batch_id;
  const path = base + "/app/many/" + board.batch_id;
  const accuracy = base + "/api/proxy/actuals/accuracy";
  const part = await page.context().request.get(accuracy + "?part=" + metal.hash, { maxRedirects: 0 });
  assert.equal(part.status(), 200);
  const comparison = catalogAccuracy(await part.json(), metal.hash, board.batch_id);
  const runAccuracy = accuracy + "?run=" + board.batch_id;
  const compare = route => route.request().method() === "GET" ? route.fulfill({ json: comparison }) : route.fallback();
  const progress = { batch_id: board.batch_id, job_type: "catalog", status: "completed", total_items: 3, completed_items: 3 };
  const report = async route => route.fulfill({ json: board });
  const counts = async route => route.fulfill({ json: progress });
  await page.route(batch, counts);
  await page.route(batch + "/catalog", report);
  await page.route(runAccuracy, compare);
  try {
    for (const width of [320, 1280]) {
      proof.current = "Compare catalog unit prices and approval warnings at " + width;
      await page.setViewportSize({ width, height: 900 });
      const opened = await page.goto(path, { waitUntil: "domcontentloaded" });
      assert.equal(opened.status(), 200);
      const row = name => page.locator("tr.cr-r").filter({ hasText: name });
      const small = row("Spacer.step");
      const saved = row("Desk organizer");
      await small.waitFor();
      await page.locator("#accuracy").getByText("No actuals matched to your parts yet.", { exact: true }).waitFor();
      assert.match(await page.locator(".cr-ans").innerText(), /1 tie with no saving \(within 2% or one cent/);
      assert.match(await small.locator(".cr-cmp").innerText(), /Make \$0\.004 .*Buy \$0\.025.*saves \$0\.021 each/);
      assert.match(await small.innerText(), /price saved on this part differs/);
      assert.doesNotMatch(await row("Tab.step").innerText(), /saves /);
      assert.match(await saved.innerText(), /Approval doesn’t cover this run’s price or quantity/);
      assert.match(await saved.innerText(), /This list has no current price/);
      await fits();
      await centerEvidence(small.locator(".cr-cmp"));
      await frame("catalog-units-" + width);
      const review = saved.getByRole("link", { name: "Review saved price", exact: true });
      await centerEvidence(saved.locator(".cr-sign"));
      await frame("catalog-warning-" + width);
      if (width === 320) {
        const [response] = await Promise.all([
          page.waitForResponse(base + "/api/proxy/cost-decisions/" + signedId),
          review.click(),
        ]);
        assert.equal(response.status(), 200);
        const record = await response.json();
        assertCatalogOrder(record, metal.hash, signedId);
        await page.waitForURL(url => url.pathname === "/app/part/" + metal.hash && url.searchParams.get("record") === signedId &&
          url.searchParams.get("lens") === "decide" && url.searchParams.get("qty") === "100");
        await page.getByRole("heading", { name: "Desk organizer — T-slot.stl", exact: true }).waitFor();
        await page.getByRole("navigation", { name: "Questions about this part" })
          .getByRole("button", { name: /^Decision/, pressed: true }).waitFor();
        const sheet = page.getByRole("complementary", { name: "The answer" });
        const supplier = sheet.getByRole("radio", { name: /^Keep buying from our supplier/, checked: true });
        await supplier.waitFor();
        assert.equal(await supplier.locator(".c.num").innerText(), "$6.20");
        const recorded = sheet.getByText(/^✓ Recorded: Keep buying from our supplier/);
        await recorded.waitFor();
        assert.match(await recorded.innerText(), /100 parts · \$6\.20 each · entered manually/);
        const signed = sheet.locator(".signoff");
        await signed.getByRole("button", { name: "Reopen sign-off", exact: true }).waitFor();
        const stamp = await signed.locator(".who").innerText();
        assert(stamp.includes(record.signoff.by) && stamp.includes("100 parts"));
        await centerEvidence(signed);
        await fits();
        await frame("catalog-decision-320");
      } else {
        await page.getByRole("link", { name: "Summary to print", exact: true }).click();
        await page.waitForURL(path + "/summary");
        const summary = page.getByRole("main", { name: "Catalog run summary" });
        const line = summary.locator("tr").filter({ hasText: "Spacer.step" });
        assert.match(await line.innerText(), /\$0\.004\s+\$0\.025/);
        assert.match(await line.innerText(), /\$2,100\.00/);
        assert.match(await summary.innerText(), /Approval doesn’t cover this run’s price or quantity/);
        await fits();
        await frame("catalog-summary-1280");
      }
      proof.checks.push({ name: proof.current, syntheticBoard: true, syntheticRunAccuracy: true,
        ...(width === 320 ? { opened: "saved decision", approved: true, quantity: 100, eachUsd: 6.2 } : { opened: "print summary" }) });
    }
  } finally {
    await page.unroute(batch, counts);
    await page.unroute(batch + "/catalog", report);
    await page.unroute(runAccuracy, compare);
  }
}
