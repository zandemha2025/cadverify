import assert from "node:assert/strict";

const base = "http://localhost:3000";
const check = base + "/app/check";
const returned = base + "/app?upgraded=1";
const usage = base + "/api/auth/me/usage";
const review = "Review your part";
const missing = "Your file is no longer waiting in this browser. Choose it again to start a check.";

// This helper runs only with the disposable accounts in workspace-privacy.
// Exercise the real browser store, identity check and review screen without
// making a payment or sending a part to the checking service.
export async function verifyHeldReturn(page, owner, other, buffer, capture) {
  const { disposable } = await import("./workspace-privacy.mjs");
  if (!disposable(process.env) || page.url() !== base + "/app" || process.env.STRIPE_SECRET_KEY ||
      process.env.STRIPE_API_BASE || typeof capture !== "function") throw new Error("Requires isolated checkout proof");
  assert(Number.isSafeInteger(owner.userId) && owner.orgId && other.orgId && other.userId !== owner.userId);
  assert.notEqual(owner.orgId, other.orgId);
  const context = page.context();
  const selected = "Bracket-支架-قطعة.stl";
  const different = "Another workshop.stl";
  const wrongUser = "Someone else.stl";
  let blocked = 0, reads = 0, simulated = false, failures = 0;
  const intercept = async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== base || url.searchParams.has("mesh_hash") ||
        (url.pathname.startsWith("/api/proxy/") && !["GET", "HEAD"].includes(request.method()))) {
      blocked++;
      return route.abort();
    }
    if (url.href === usage && request.method() === "GET") {
      if (request.headers()["x-scalecad-account-id"] !== String(owner.userId)) {
        failures++;
        return route.abort();
      }
      const response = await route.fetch({ maxRedirects: 0 });
      if (response.status() !== 200) {
        failures++;
        return route.fulfill({ response });
      }
      const actual = await response.json();
      reads++;
      if (actual.plan === "pro") failures++;
      if (simulated) return route.fulfill({ response, json: {
        ...actual, plan: "pro", unlimited: false, cap: 120, used: 0, remaining: 120, phone_verification_required: false,
      } });
      return route.fulfill({ response });
    }
    return route.fallback();
  };
  const status = page.locator(".toast").filter({ has: page.getByRole("button", { name: "Dismiss plan update" }) });
  const open = async (tab, href) => {
    const response = await tab.goto(href);
    assert.equal(response.status(), 200);
    assert.equal(response.headers()["x-proofshape-build"], process.env.GITHUB_SHA);
  };
  const seed = (records) => page.evaluate(async ({ records, bytes }) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("scalecad-pending-part", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("parts");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction("parts", "readwrite");
        const store = tx.objectStore("parts");
        for (const { userId, orgId, name } of records) {
          const file = new File([Uint8Array.from(bytes)], name, { type: "model/stl", lastModified: 1 });
          store.put({ userId, orgId, file, type: file.type, lastModified: 1, name, savedAt: Date.now() }, [userId, orgId]);
        }
        const count = store.count();
        tx.oncomplete = () => resolve(count.result);
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }, { records, bytes: [...buffer] });
  await context.route("**/*", intercept);
  let second;
  try {
    await open(page, returned);
    await status.getByText(/couldn’t confirm a new plan/).waitFor();
    assert.doesNotMatch(await status.innerText(), /Pro is active|receipt|Review your part/i);
    assert.equal(page.url(), base + "/app");
    await capture("unconfirmed-return", status);

    simulated = true;
    assert.equal(await seed([
      { ...owner, orgId: other.orgId, name: different },
      { ...owner, userId: other.userId, name: wrongUser },
    ]), 2);
    await open(page, check + "?held=1");
    await page.getByText(missing, { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Check it", exact: true }).count(), 0);
    const screen = page.getByRole("main", { name: "Check a part" });
    assert.doesNotMatch(await screen.innerText(), /Another workshop|Someone else/);
    await capture("held-other-workspace", screen);
    assert.equal(await seed([{ ...owner, name: selected }]), 3);
    await open(page, returned);
    const reviewLink = status.getByRole("link", { name: review, exact: true });
    await reviewLink.waitFor();
    assert.match(await status.innerText(), /Pro is active\. 120 checks a month\./);
    assert.equal(await reviewLink.getAttribute("href"), "/app/check?held=1");
    assert.equal(page.url(), base + "/app");
    await capture("held-ready", status);

    second = await context.newPage();
    second.on("pageerror", () => failures++);
    await second.setViewportSize({ width: 1024, height: 768 });
    await Promise.all([reviewLink.click(), open(second, check + "?held=1")]);
    async function read(tab) {
      const main = tab.getByRole("main", { name: "Check a part" });
      await main.getByText(selected, { exact: true }).or(main.getByText(missing, { exact: true })).waitFor();
      assert.doesNotMatch(await main.innerText(), /Another workshop|Someone else/);
      const picked = (await main.getByText(selected, { exact: true }).count()) === 1;
      assert.equal(await main.getByRole("button", { name: "Check it", exact: true }).count(), picked ? 1 : 0);
      if (picked) {
        const zone = tab.getByRole("group", { name: "Drop a CAD file here" });
        await zone.getByText(/new file uses 1 check/).waitFor();
        assert(buffer.length > 1 && buffer.length < 1024, "Expected a small generated mesh");
        await zone.getByText(`${buffer.length} bytes · Ready to check`).waitFor();
        await capture("held-review", zone);
        await zone.getByRole("button", { name: "Choose another", exact: true }).click();
        await zone.getByRole("button", { name: "Choose a file", exact: true }).waitFor();
      }
      return picked;
    }
    const results = await Promise.all([read(page), read(second)]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal(await seed([]), 2);
    assert(reads >= 4);
    assert.equal(blocked, 0);
    assert.equal(failures, 0);
    return { syntheticPro: true, actualAccountReads: reads, tabs: 2, restored: 1, preserved: 2, uploadAttempts: blocked };
  } finally {
    if (second) await second.close();
    await context.unroute("**/*", intercept);
  }
}
