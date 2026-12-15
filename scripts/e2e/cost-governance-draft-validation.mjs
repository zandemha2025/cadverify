// Pass Playwright's page in CI, or tab.playwright from cua_repl locally.
import assert from "node:assert/strict";

export async function assertApprovalDraftGuard(page, dirty) {
  assert.equal(
    await page.getByRole("button", { name: "Approve", exact: true }).isEnabled(),
    !dirty,
    "approval must wait for the displayed outcome note to be saved",
  );
  if (dirty) {
    assert.match(
      await page.getByTestId("record-disposition-unsaved").innerText(),
      /Unsaved outcome note/,
    );
  }
}

const button = (scope, name) => scope.getByRole("button", { name, exact: typeof name === "string" });
const outcomeNote = scope => scope.getByRole("textbox", { name: /^Outcome note(?: \(optional\))?$/ });

async function checkSupplierTerms(panel, approved) {
  const title = approved ? "Approved supplier price" : "Recorded supplier price";
  const figures = panel.locator(".top .figs .fig");
  const order = figures.first();
  await order.getByText(title, { exact: true }).waitFor();
  assert.equal(await order.locator("b").innerText(), "$6.20 each");
  assert.equal(await order.locator("small").innerText(), "entered manually · 100 parts · $12.40 per 2 · $620.00 total");
  const approval = panel.getByRole("group", { name: "Supplier terms for approval" });
  await approval.getByText(title, { exact: true }).waitFor();
  await approval.getByText("$6.20 each · entered manually · 100 parts · $12.40 per 2 · $620.00 total", { exact: true }).waitFor();
  return { order, approval, figures };
}

export async function assertApprovalQuantity(panel, saved, other, capture) {
  assert.notEqual(saved, other);
  const qty = panel.getByLabel("Outcome quantity", { exact: true });
  const note = outcomeNote(panel);
  const approve = button(panel, "Approve");
  const restore = button(panel, "Show saved outcome");
  const rationale = await note.inputValue();
  assert.equal(await qty.inputValue(), String(saved));
  assert(await approve.isEnabled(), "the saved quantity should be approvable");
  await qty.selectOption(String(other));
  await restore.waitFor();
  assert.equal(await qty.inputValue(), String(other));
  assert(await approve.isDisabled(), "changing quantity must prevent approval of the saved order");
  await note.fill((process.env.GITHUB_EVENT_NAME === "push" ? "Order note " : "تجربة 部品 ").repeat(90));
  assert(await button(panel, /^Save (?:outcome )?note$/).isDisabled(), "the draft must not change another order's rationale");
  await restore.evaluate(el => el.scrollIntoView({ block: "center" }));
  await capture();
  await restore.click();
  await restore.waitFor({ state: "hidden" });
  assert.equal(await qty.inputValue(), String(saved));
  assert.equal(await note.inputValue(), rationale);
  assert(await approve.isEnabled(), "restoring the saved order must allow approval again");
}

async function checkRecordLabels(page, id, width, frame) {
  const list = page.getByRole("region", { name: "Records by part" });
  const selected = list.getByRole("button", { pressed: true });
  await selected.waitFor();
  assert.match(await selected.locator("b").innerText(), /\b100 parts\b/);
  assert((await selected.locator("small").innerText()).endsWith("#" + id.slice(-6)));
  const example = list.getByRole("button", { name: /for 1 part\b/ }).last();
  await example.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  const labels = await list.locator("button[aria-pressed]").evaluateAll(async buttons => {
    await document.fonts.ready;
    return buttons.map(button => {
      const title = button.querySelector("b");
      const detail = button.querySelector("small");
      const readable = el => el.clientWidth > 0 && el.clientHeight > 0 &&
        el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1;
      return readable(title) && readable(detail) &&
        title.getBoundingClientRect().bottom <= detail.getBoundingClientRect().top + 1;
    });
  });
  assert(labels.length >= 2 && labels.every(Boolean), "A record hides its quantity, range or ID at " + width);
  await frame("record-quantities-" + width);
  return labels.length;
}

/** Use the new, unreviewed recheck in the disposable machine comparison workspace. */
export async function checkRecordedOrder({ page, base, metal, frame, fits, proof }) {
  const { disposable } = await import("../../frontend/scripts/workspace-privacy.mjs");
  const { expectedUnit } = await import("../../frontend/scripts/first-cost.mjs");
  assert(base === "http://localhost:3000" && disposable(process.env));
  const current = new URL(page.url());
  const id = current.searchParams.get("record");
  assert(current.origin === base && current.pathname === "/app/part/" + metal.hash && id && id !== metal.id);
  const api = base + "/api/proxy/cost-decisions/" + encodeURIComponent(id);
  const read = async () => {
    const response = await page.context().request.get(api, { maxRedirects: 0 });
    assert.equal(response.status(), 200);
    const record = await response.json();
    assert.equal(record.mesh_hash, metal.hash);
    assert.equal(record.id, id);
    return record;
  };
  proof.current = "Review supplier terms before recording a new order";
  const original = await read();
  assert(!original.user_disposition && !original.is_stale && original.approval_status === "unreviewed");
  const quantities = original.result.quantities;
  assert(quantities.includes(100));
  const other = quantities.find(q => q > 100) ?? quantities.find(q => q !== 100);
  assert(other != null);
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto(base + "/app/parts/records/" + encodeURIComponent(id), { waitUntil: "domcontentloaded" });
  const panel = page.getByRole("complementary", { name: "The selected record" });
  await panel.getByLabel("Outcome quantity", { exact: true }).selectOption("100");
  const supplier = panel.getByRole("radio", { name: "Keep buying from our supplier", exact: true });
  const review = panel.getByRole("group", { name: "Review supplier terms" });
  const confirm = button(review, "Record supplier choice");
  await supplier.click();
  await confirm.waitFor();
  assert.match(await review.innerText(), /100 parts\s+\$12\.40 per 2 \(\$6\.20 each\) · you entered it/);
  assert(await button(panel, "Approve").isDisabled());
  await confirm.evaluate(el => el.scrollIntoView({ block: "center" }));
  await fits();
  await frame("approval-terms-320");
  await button(review, "Cancel").click();
  assert.equal((await read()).disposition_updated_at, original.disposition_updated_at);

  const rationale = process.env.GITHUB_EVENT_NAME === "push"
    ? "Reviewed supplier pricing for 100 parts."
    : "Reviewed for this order · الفحص · 確認";
  await outcomeNote(panel).fill(rationale);
  await supplier.click();
  const [saved] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "PUT" && r.url() === api + "/disposition"),
    confirm.click(),
  ]);
  assert.equal(saved.status(), 200);
  assert.deepEqual(saved.request().postDataJSON(), {
    disposition: "supplier", quantity: 100, note: rationale,
    expected_supplier: { usd_each: 6.2, source: "you" },
    expected_review: { disposition_updated_at: null, approved_at: null },
  });
  await review.waitFor({ state: "hidden" });
  await checkSupplierTerms(panel, false);
  const recorded = await read();
  assert.equal(recorded.disposition_note, rationale);
  assert(recorded.disposition_updated_at);
  const terms = { supplier: true, quantity: 100, usd_each: 6.2, price_source: "you",
    lot: { price_usd: 12.4, per: 2 }, order_usd: "620.00" };
  assert.deepEqual(recorded.disposition_basis, terms);
  proof.checks.push({ name: proof.current, canceledWithoutSaving: true, terms });

  for (const width of [320, 1280]) {
    proof.current = "Restore the recorded quantity and note before approval at " + width;
    await page.setViewportSize({ width, height: 900 });
    await assertApprovalQuantity(panel, 100, other, async () => {
      await checkSupplierTerms(panel, false);
      await fits();
      await page.locator(".rc-toastwrap .toast").waitFor({ state: "hidden" });
      await frame("approval-guard-" + width);
    });
    const restored = await read();
    assert.equal(restored.disposition_updated_at, recorded.disposition_updated_at);
    assert.equal(restored.approval_status, "unreviewed");
    assert.equal(restored.disposition_note, rationale);
    await button(panel, "Approve").evaluate(el => el.scrollIntoView({ block: "center" }));
    await fits();
    await frame("approval-restored-" + width);
    proof.checks.push({ name: proof.current, saved: 100, other, restored: true });
  }
  // A tab opened before deployment knows its workspace but cannot identify the review it displayed.
  const account = await saved.request().headerValue("x-scalecad-account-id");
  const workspace = await saved.request().headerValue("x-scalecad-workspace-id");
  assert(account && workspace);
  const oldTab = async (method, path, data) => {
    const response = await page.context().request.fetch(api + path, {
      method, data, maxRedirects: 0,
      headers: { origin: base, "x-scalecad-account-id": account, "x-scalecad-workspace-id": workspace },
    });
    assert.equal(response.status(), 409);
    const error = await response.json();
    assert.equal(error.code, "decision_review_required");
    assert.match(error.message, /Refresh/);
    assert.equal(error.detail, error.message, "The older Part screen reads only detail");
  };
  proof.current = "An older tab must reload before signing the current order";
  await oldTab("POST", "/approve", { note: "Approved" });
  assert.equal((await read()).approval_status, "unreviewed");

  proof.current = "Approve the restored supplier order and read it back";
  const [approval] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "POST" && r.url() === api + "/approve"),
    button(panel, "Approve").click(),
  ]);
  assert.equal(approval.status(), 200);
  assert.deepEqual(approval.request().postDataJSON().expected_review,
    { disposition_updated_at: recorded.disposition_updated_at, approved_at: null });
  await button(panel, "Reopen").waitFor();
  const signed = await read();
  assert.equal(signed.approval_status, "approved");
  assert.deepEqual(signed.disposition_basis, terms);
  assert.equal(signed.disposition_note, rationale);
  proof.current = "An older tab cannot reopen or withdraw a signed order";
  await oldTab("DELETE", "/approve");
  await oldTab("PUT", "/disposition", { disposition: null });
  const kept = await read();
  assert(kept.approved_at && kept.approved_at === signed.approved_at);
  assert.equal(kept.disposition_updated_at, signed.disposition_updated_at);
  assert.deepEqual(kept.disposition_basis, terms);
  proof.checks.push({ name: proof.current, oldTabRefusals: 3, oldPartRefresh: true, signedOrderPreserved: true });
  await checkSupplierTerms(panel, true);
  const milling = signed.result.estimates.filter(e => e.quantity === 100 && e.process === "cnc_3axis" && e.owned_in_house);
  assert.equal(milling.length, 1);
  await page.reload({ waitUntil: "domcontentloaded" });
  for (const width of [320, 1280]) {
    proof.current = "Read signed supplier terms beside approval after reload at " + width;
    await page.setViewportSize({ width, height: 900 });
    await button(panel, "Reopen").waitFor();
    const visibleRecordLabels = await checkRecordLabels(page, id, width, frame);
    const { order, approval, figures } = await checkSupplierTerms(panel, true);
    assert.equal(await figures.count(), 2);
    const comparison = figures.nth(1);
    assert.equal(await comparison.locator("span").innerText(), "In-house estimate at 100");
    const estimate = await comparison.locator("b").innerText();
    assert.equal(estimate, expectedUnit(milling[0].unit_cost_usd) + " each");
    assert.notEqual(estimate, "$6.20 each");
    const choice = panel.getByRole("combobox", { name: "Route the outcome is about" });
    await choice.focus();
    const controls = await choice.evaluate(async el => {
      await document.fonts.ready;
      const text = el.previousElementSibling;
      const [caption, value] = el.closest("aside").querySelector(".rc-outcome").children;
      const a = caption.getBoundingClientRect(), b = value.getBoundingClientRect();
      const select = el.getBoundingClientRect(), label = text.getBoundingClientRect();
      return {
        gap: Math.max(b.left - a.right, b.top - a.bottom),
        wraps: text.textContent === el.selectedOptions[0].textContent && text.clientWidth >= text.scrollWidth - 1 &&
          label.top >= select.top && label.bottom <= select.bottom,
        usable: el === document.activeElement && select.height >= 42,
      };
    });
    assert(controls.gap >= 3 && controls.wraps && controls.usable, JSON.stringify(controls));
    for (const [target, label] of [[order, "order"], [choice, "route"], [approval, "signed"]]) {
      const visible = await target.evaluate(async el => {
        await document.fonts.ready;
        el.scrollIntoView({ block: "center", behavior: "instant" });
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const box = el.getBoundingClientRect();
        return box.top >= 0 && box.bottom <= innerHeight && el.scrollWidth <= el.clientWidth + 1 &&
          el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      });
      assert(visible, "The supplier " + label + " must fit and be visible");
      await fits();
      await frame("approval-" + label + "-" + width);
    }
    proof.checks.push({ name: proof.current, approved: true, terms, estimate, controls, visibleRecordLabels });
  }
}
