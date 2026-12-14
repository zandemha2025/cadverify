// The conversion job owns both isolated browser contexts and always revokes its cost-only link.
import assert from "node:assert/strict";
import { disposable } from "./workspace-privacy.mjs";

const shop = "Fixture shop · 長崎 · القاهرة";
const route = "/app/shop/actuals?view=replies";
const price = "$0.004";

export async function submitReply(guest, body, frame) {
  assert(disposable(process.env) && new URL(guest.url()).origin === "http://localhost:3000");
  assert.equal(body.quote_enabled, true);
  assert.equal(body.quantity, 17);
  const form = guest.getByRole("region", { name: "Send your quote" });
  if (!body.process) await form.getByLabel("Manufacturing process").selectOption("cnc_3axis");
  await form.getByLabel("Price each (USD)").fill("0.004");
  await form.getByLabel("Lead time (days, optional)").fill("7");
  await form.getByLabel("Shop (optional)").fill(shop);
  const send = form.getByRole("button", { name: "Send quote" });
  await send.scrollIntoViewIfNeeded();
  await frame("reply-submit-320", guest);
  const [posted] = await Promise.all([
    guest.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith("/quote")),
    send.click(),
  ]);
  assert.equal(posted.status(), 200);
  const result = await posted.json();
  assert.equal(result.quantity, 17);
  assert.equal(result.process, body.process || "cnc_3axis");
  const sent = guest.getByRole("region", { name: "Quote sent" });
  await sent.waitFor();
  assert.match(await sent.innerText(), /quantity 17\./);
  assert((await sent.innerText()).includes(price + " each"));
  await sent.scrollIntoViewIfNeeded();
  await frame("reply-sent-320", guest);
}

export async function checkBuyerReplies({ page, base, proof, frame, fits }) {
  assert(disposable(process.env) && base === "http://localhost:3000");
  proof.current = "Open the unread supplier reply after the part link closes";
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(base + "/app/account/notifications");
  await page.getByRole("button", { name: /^Unread\b/ }).click();
  const notice = page.getByRole("button").filter({ hasText: shop });
  await notice.click();
  const group = page.getByRole("link", { name: "Review replies" });
  await group.waitFor();
  const amount = notice.locator('bdi[dir="ltr"]').filter({ hasText: /^\s*— \$0\.004 each at 17$/ });
  assert(await amount.first().isVisible());
  const open = page.getByRole("link", { name: /^Open notification:/ }).first();
  assert.equal(await group.getAttribute("href"), route);
  assert.equal(await open.getAttribute("href"), route);
  await frame("reply-alert-1440");
  await open.click();

  const panel = page.getByRole("region", { name: "Unverified quotes" });
  const reply = panel.getByRole("article").filter({ hasText: shop });
  await reply.waitFor();
  assert.equal(page.url(), base + route);
  for (const label of [price + " each", "17 parts"]) {
    assert(await reply.getByText(label, { exact: true }).isVisible(), label);
  }
  await reply.locator("summary").click();
  await reply.getByText(/Supplier lead time · 7 days/).waitFor();
  await fits();
  await frame("reply-open-1440");
  proof.checks.push({ name: proof.current, unitUsd: 0.004, quantity: 17, leadDays: 7, unverified: true });

  proof.current = "Recover a sub-cent price after an empty search at phone width";
  await page.setViewportSize({ width: 320, height: 568 });
  await fits();
  assert(await reply.evaluate(el => [el, ...el.querySelectorAll("h3,p,summary")].every(
    x => x.scrollWidth <= x.clientWidth + 1)));
  for (const label of [price + " each", "17 parts"]) {
    assert(await reply.getByText(label, { exact: true }).evaluate(el =>
      el.getBoundingClientRect().top >= 0 && el.getBoundingClientRect().bottom <= innerHeight), label);
  }
  await frame("reply-first-320");
  await reply.scrollIntoViewIfNeeded();
  await frame("reply-open-320");
  const search = panel.getByRole("searchbox");
  await search.fill("Missing shop".repeat(60));
  await panel.getByText("No matching replies.").waitFor();
  assert.equal(await reply.count(), 0);
  await fits();
  await frame("reply-empty-320");
  await search.fill("القاهرة");
  await reply.waitFor();
  await panel.getByRole("button", { name: "Clear search" }).click();
  assert.equal(await search.inputValue(), "");
  assert(await search.evaluate(el => document.activeElement === el));
  await page.getByRole("link", { name: "All actual costs" }).click();
  const jobs = page.getByRole("region", { name: "Logged actuals" });
  const back = jobs.getByRole("link", { name: "Supplier replies" });
  await back.waitFor();
  const actual = jobs.locator(".tr").filter({ hasText: shop });
  await actual.scrollIntoViewIfNeeded();
  assert(await actual.getByText("Unverified", { exact: true }).isVisible());
  for (const [label, value] of [["Cost each", price], ["Quantity", "17"]]) {
    const cell = actual.locator(".num").filter({ hasText: label });
    assert.equal((await cell.innerText()).trim().replace(/\s+/g, " "), label + " " + value);
    assert(await cell.locator(".sr").evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.width >= 32 && box.height >= 10 && getComputedStyle(el).clip === "auto";
    }), label);
  }
  await fits();
  await frame("reply-actuals-320");
  await back.click();
  await reply.waitFor();
  assert.equal(page.url(), base + route);
  const copiedSearches = await pageThroughReplies(page, base, frame, fits);
  proof.checks.push({ name: proof.current, cleared: true, unitUsd: 0.004, unverified: true, simulatedRows: 26, focusedReply: 26, copiedSearches });
}

// The real submission and readback above remain untouched. Exercise a long
// inbox in the browser without adding 26 records to the service.
async function pageThroughReplies(page, base, frame, fits) {
  const url = base + "/api/proxy/ground-truth";
  const records = Array.from({ length: 26 }, (_, i) => ({
    id: "reply-" + i, unverified_quote: true,
    part_id: i === 25 ? "a".repeat(56) + "b".repeat(8) : "Bearing-" + (i + 1),
    quantity: i === 25 ? 1000000 : i + 1, actual_unit_cost_usd: 0.004,
    shop: i === 25 ? "Receipt · القاهرة · 長崎" : "Fixture shop " + (i + 1),
    created_at: "2026-01-01T00:00:00Z", process: "cnc_3axis", currency: "USD",
  }));
  const fixture = route => route.fulfill({ json: { total: records.length, records } });
  await page.route(url, fixture);
  try {
    await page.setViewportSize({ width: 390, height: 740 });
    await page.goto(base + route);
    const panel = page.getByRole("region", { name: "Unverified quotes" });
    const more = panel.getByRole("button", { name: "Show 1 more", exact: true });
    await more.waitFor();
    assert.equal(await panel.getByRole("article").count(), 25);
    await more.focus();
    await more.press("Enter");
    const last = panel.getByRole("article").filter({ hasText: "Receipt · القاهرة" });
    await last.locator("summary:focus").waitFor();
    assert(await last.getByText("1,000,000 parts", { exact: true }).isVisible());
    assert(await last.locator("summary").evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= innerHeight && el.contains(document.elementFromPoint(
        box.left + box.width / 2, box.top + box.height / 2));
    }));
    await fits();
    await frame("reply-keyboard-390");

    const quantity = await last.locator(".num p").innerText();
    const part = await last.locator("summary bdi").innerText();
    assert.equal(part, "Part ID aaaaaaaa…bbbbbbbb");
    const search = panel.getByRole("searchbox");
    await search.fill("2 parts");
    await panel.getByText("Showing 1 of 1 · Newest first", { exact: true }).waitFor();
    assert.equal(await panel.getByRole("article").locator(".num p").innerText(), "2 parts");
    await fits();
    await frame("reply-quantity-390");
    const terms = [quantity.split(" ")[0], quantity, part];
    for (const term of terms) {
      await search.fill(term);
      await panel.getByText("Showing 1 of 1 · Newest first", { exact: true }).waitFor();
      assert.equal(await panel.getByRole("article").count(), 1, term);
      assert.equal(await last.locator("summary bdi").innerText(), part);
      assert.equal(await last.locator(".num p").innerText(), "1,000,000 parts");
    }
    await fits();
    await frame("reply-search-390");
    return terms.length;
  } finally {
    await page.unroute(url, fixture);
  }
}
