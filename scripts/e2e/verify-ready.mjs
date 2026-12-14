import assert from "node:assert/strict";

// Verify changes the URL before the new account's record list is ready.
export async function firstVerifyCheck(page) {
  const action = page.getByRole("button", { name: "Check your first CAD part: upload STEP, STL, or IGES", exact: true });
  await action.waitFor({ state: "visible", timeout: 20_000 });
  assert(await action.isEnabled(), "A new account must be able to start its first check");
}

// Costing and the stage's STEP preview are independent requests. Let the action
// navigate within Verify while they run, but finish reading before a page load.
export async function withStepPreview(page, timeout, action) {
  const preview = page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() === "POST" && url.pathname === "/api/proxy/validate/preview-mesh" && !url.search;
  }, { timeout });
  const [response, result] = await Promise.all([preview, action()]);
  assert.equal(response.status(), 200, "The STEP preview failed");
  const bytes = await response.body();
  assert(bytes.length > 20 && bytes.toString("ascii", 0, 4) === "glTF", "Expected a GLB preview");
  assert.equal(bytes.readUInt32LE(4), 2, "Expected glTF 2");
  assert.equal(bytes.readUInt32LE(8), bytes.length, "Incomplete GLB preview");
  return result;
}
