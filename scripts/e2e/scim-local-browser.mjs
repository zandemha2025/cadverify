// Run only inside scim-local.py. Fresh credentials arrive on stdin.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "../../frontend/node_modules/playwright-core/index.mjs";

const { base, cookies, employee, adminKey, employeeKey, org } = JSON.parse(readFileSync(0, "utf8"));
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.equal(cookies.length, 2);
assert.notEqual(cookies[0].value, cookies[1].value);
const out = process.env.E2E_ARTIFACT_DIR;
const url = base + "/api/v1/orgs";
const browser = await chromium.launch();
const report = { version: browser.version(), status: "FAILED", steps: [] };

async function setActive(enabled) {
  const res = await fetch(base + "/scim/v2/Users/" + employee, {
    method: "PATCH",
    redirect: "error",
    headers: { Authorization: "Bearer " + adminKey, "Content-Type": "application/scim+json" },
    body: JSON.stringify({ Operations: [{ op: "replace", path: "active", value: enabled }] }),
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).active, enabled);
}

try {
  const pages = [];
  for (const [index, cookie] of cookies.entries()) {
    const context = await browser.newContext({ viewport: { width: index ? 360 : 1280, height: 760 } });
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === base ? route.continue() : route.abort(),
    );
    await context.addCookies([{ ...cookie, url: base, httpOnly: true }]);
    pages.push(await context.newPage());
  }

  async function check(label, expected) {
    const responses = await Promise.all([
      ...pages.map((page) => page.goto(url)),
      fetch(url, { headers: { Authorization: "Bearer " + employeeKey }, redirect: "error" }),
    ]);
    const statuses = [responses[0].status(), responses[1].status(), responses[2].status];
    const end = performance.now();
    report.steps.push({ label, statuses });
    assert.deepEqual(statuses, [expected, expected, expected]);
    for (const response of responses) {
      const body = await response.json();
      if (expected === 200) assert.equal(body.active_org_id, org);
      else assert.ok(!("organizations" in body));
    }
    return end;
  }

  await check("Existing sessions and key", 200);
  const start = performance.now();
  await setActive(false);
  const confirmed = performance.now();
  const denied = await check("First requests after suspension", 401);
  report.elapsedMs = { requestToDenials: denied - start, confirmationToDenials: denied - confirmed };
  await setActive(false);
  await check("Repeated suspension", 401);
  await setActive(true);
  await check("Reactivated with old sessions and key", 401);
  report.status = "PASS";
} finally {
  await browser.close();
  await writeFile(path.join(out, "sessions.json"), JSON.stringify(report, null, 2) + "\n");
}
