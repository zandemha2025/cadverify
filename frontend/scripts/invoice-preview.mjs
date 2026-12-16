import assert from "node:assert/strict";
import { disposable } from "./workspace-privacy.mjs";

const invoices = [
  { quantity: 1, total: "0.00004", each: 0.00004, label: "$0.00004 each" },
  { quantity: 1, total: "1299.9945", each: 1299.9945, label: "$1,299.9945 each" },
  { quantity: 3, total: "1.00", each: 1 / 3, label: "about $0.333333 each" },
];

export function checkInvoiceRows(rows, hash) {
  assert.deepEqual(rows.map(r => [r.status, r.part?.key, r.values.source_type, r.values.quantity, r.values.cost_each]),
    invoices.map(r => ["matched", hash, "invoice", r.quantity, r.each]));
}

export function checkInvoiceLabel(label, line) {
  assert.equal(label.text, "Row " + line);
  assert.equal(label.lines, 1, "Invoice row number wraps");
  assert(label.gap >= 0, "Invoice row number overlaps the part");
}

async function checkSource(dialog, center, unobstructed) {
  const source = dialog.getByRole("combobox", { name: "Source for rows without a kind", exact: true });
  await source.waitFor();
  assert.equal(await source.inputValue(), "bought");
  assert.deepEqual(await source.locator("option").allTextContents(),
    ["In-house job", "Supplier invoice or PO receipt", "Supplier quote"]);
  await center(source);
  assert(await unobstructed(source), "Invoice source is covered");
}

/** Read the real preview for the checked organizer, then cancel without importing any rows. */
export async function checkInvoicePreview({ page, base, metal, proof, frame, select, center, unobstructed }) {
  assert(base === "http://localhost:3000" && disposable(process.env));
  const stress = process.env.GITHUB_EVENT_NAME === "pull_request";
  const machine = stress
    ? "Mill 3 · 台中 · ورشة ٤ · " + "LINE03STATION027".repeat(4) : "Mill 3";
  // Empty CSV lines do not add invoices. They move the last label to Row 5001.
  const lines = [2, 3, stress ? 5001 : 4];
  const csv = ["Invoice,File name,Process,Machine,Quantity,Total cost", ...invoices.map((r, i) =>
    (i === 2 ? "\n".repeat(lines[i] - 4) : "") + `INV-10${i},Desk organizer — T-slot.stl,cnc_3axis,${i === 0 ? machine : "Mill 4"},${r.quantity},${r.total}`
  )].join("\n");
  const file = { name: "Invoices.csv", mimeType: "text/csv", buffer: Buffer.from(csv) };
  const api = base + "/api/proxy/actuals/";
  let imports = 0;
  const guard = route => { imports++; return route.abort(); };
  await page.route(api + "import", guard);
  try {
    proof.current = "Open invoice preview for the checked part";
    await page.setViewportSize({ width: 320, height: 900 });
    const opened = await page.goto(base + "/app/shop/actuals", { waitUntil: "networkidle" });
    assert.equal(opened.status(), 200);
    const open = page.locator(".pagehead").getByRole("button", { name: "Import actuals", exact: true });
    const dialog = page.getByRole("dialog", { name: "Import actuals", exact: true });
    for (const width of [320, 1280]) {
      proof.current = "Preview invoice amounts and cancel at " + width;
      await page.setViewportSize({ width, height: 900 });
      const [response] = await Promise.all([page.waitForResponse(api + "preview"), select(file, open)]);
      assert.equal(response.status(), 200);
      const preview = await response.json();
      checkInvoiceRows(preview.rows, metal.hash);
      assert.deepEqual(preview.rows.map(row => row.line), lines);
      await checkSource(dialog, center, unobstructed);
      const reason = "the file has a column named “Invoice”";
      assert.equal(preview.mapping.source_guess, reason);
      await dialog.getByText("We suggested this because " + reason, { exact: false }).waitFor();
      assert(await dialog.locator(".db").evaluate(el => el.scrollWidth <= el.clientWidth + 1), "Invoice mapping overflows");
      await dialog.getByRole("group", { name: "Cost is" }).getByRole("button", { name: "Whole quantity", pressed: true }).waitFor();
      await frame("invoice-source-" + width);
      await dialog.getByRole("button", { name: "Check 3 rows", exact: true }).click();
      const rows = dialog.getByRole("list", { name: "Rows of the file" }).getByRole("listitem");
      await rows.first().waitFor();
      assert.equal(await rows.count(), invoices.length);
      await rows.first().getByText(machine, { exact: false }).waitFor();
      const labels = await rows.evaluateAll(items => items.map(item => {
        const marker = item.firstElementChild;
        const range = document.createRange();
        range.selectNodeContents(marker);
        const gap = marker.nextElementSibling.getBoundingClientRect().left - range.getBoundingClientRect().right;
        // React can split "Row " and its number into two text nodes on the same line.
        const tops = Array.from(range.getClientRects(), rect => Math.round(rect.top));
        return { text: marker.textContent, lines: new Set(tops).size, gap };
      }));
      labels.forEach((label, i) => checkInvoiceLabel(label, lines[i]));
      for (const [i, invoice] of invoices.entries()) {
        await rows.nth(i).getByText("Invoice or PO receipt", { exact: true }).waitFor();
        const price = rows.nth(i).getByText(invoice.label, { exact: false });
        await center(price);
        assert(await unobstructed(price), "Invoice price is covered");
        if (width === 320 ? i !== 1 : i === 1) await frame(`invoice-row-${i + 1}-${width}`);
      }
      assert(await rows.evaluateAll(nodes => nodes.every(el => el.scrollWidth <= el.clientWidth + 1)));
      assert(await dialog.getByRole("button", { name: "Import 3 rows", exact: true }).isEnabled());
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal(imports, 0);
      proof.checks.push({ name: proof.current, prices: invoices.map(r => r.label), labels, imports });
    }
  } finally {
    await page.unroute(api + "import", guard);
  }
}
