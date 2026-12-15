// Exercise display-only catalog fixtures and follow the review link to a real disposable record.
import assert from "node:assert/strict";
import { disposable } from "./workspace-privacy.mjs";

export function catalogFixture(metal) {
  const mill = { machine: "Mill 3 · 台中 · ورشة ٤", process: "cnc_3axis", owned: true };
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
      part_key: metal.hash, cost_decision_id: metal.id, unit_cost_usd: null, total_cost_usd: null,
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

export async function checkCatalogPricing({ page, base, metal, frame, fits, proof }) {
  assert(base === "http://localhost:3000" && disposable(process.env));
  const board = catalogFixture(metal);
  const batch = base + "/api/proxy/batch/" + board.batch_id;
  const path = base + "/app/many/" + board.batch_id;
  const progress = { batch_id: board.batch_id, job_type: "catalog", status: "completed", total_items: 3, completed_items: 3 };
  const report = async route => route.fulfill({ json: board });
  const counts = async route => route.fulfill({ json: progress });
  await page.route(batch, counts);
  await page.route(batch + "/catalog", report);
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
      assert.match(await page.locator(".cr-ans").innerText(), /1 tie with no saving \(within 2% or one cent/);
      assert.match(await small.locator(".cr-cmp").innerText(), /Make \$0\.004 .*Buy \$0\.025.*saves \$0\.021 each/);
      assert.match(await small.innerText(), /price saved on this part differs/);
      assert.doesNotMatch(await row("Tab.step").innerText(), /saves /);
      assert.match(await saved.innerText(), /Approval doesn’t cover this run’s price or quantity/);
      assert.match(await saved.innerText(), /This list has no current price/);
      await fits();
      await small.scrollIntoViewIfNeeded();
      await frame("catalog-units-" + width);
      const review = saved.getByRole("link", { name: "Review saved price", exact: true });
      await review.scrollIntoViewIfNeeded();
      await frame("catalog-warning-" + width);
      if (width === 320) {
        const [response] = await Promise.all([
          page.waitForResponse(base + "/api/proxy/cost-decisions/" + metal.id),
          review.click(),
        ]);
        assert.equal(response.status(), 200);
        const record = await response.json();
        assert.equal(record.id, metal.id);
        assert.equal(record.mesh_hash, metal.hash);
        await page.waitForURL(url => url.pathname === "/app/part/" + metal.hash && url.searchParams.get("record") === metal.id &&
          url.searchParams.get("lens") === "decide" && url.searchParams.get("qty") === "100");
        await page.getByRole("heading", { name: "Desk organizer — T-slot.stl", exact: true }).waitFor();
        await page.getByRole("navigation", { name: "Questions about this part" })
          .getByRole("button", { name: /^Decision/, pressed: true }).waitFor();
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
      proof.checks.push({ name: proof.current, syntheticBoard: true, opened: width === 320 ? "saved decision" : "print summary" });
    }
  } finally {
    await page.unroute(batch, counts);
    await page.unroute(batch + "/catalog", report);
  }
}
