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

export async function assertApprovalQuantity(panel, saved, other, capture) {
  assert.notEqual(saved, other);
  const qty = panel.getByLabel("Outcome quantity", { exact: true });
  const approve = panel.getByRole("button", { name: "Approve", exact: true });
  const back = panel.getByRole("button", { name: "Show saved outcome", exact: true });
  assert.equal(await qty.inputValue(), String(saved));
  assert(await approve.isEnabled(), "the recorded quantity should be approvable");
  await qty.selectOption(String(other));
  await back.waitFor();
  assert.equal(await qty.inputValue(), String(other));
  assert(await approve.isDisabled(), "changing quantity must prevent approval of the saved order");
  await back.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await capture();
  await back.click();
  await back.waitFor({ state: "hidden" });
  assert.equal(await qty.inputValue(), String(saved), "restore must show the recorded quantity");
  assert(await approve.isEnabled(), "restoring the recorded quantity should allow approval again");
}
