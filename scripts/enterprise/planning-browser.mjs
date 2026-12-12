// Run with an isolated database, a V4 production build and no real email or CAD.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { grantLocalPaidAccess, isLoopbackOrigin } from "../e2e/local-admin-api-key.mjs";
const root = fileURLToPath(new URL("../../", import.meta.url));
const { chromium } = createRequire(new URL("../../frontend/package.json", import.meta.url))("playwright-core");
const { APP_URL: base, API_URL: api, DATABASE_URL: db, E2E_ARTIFACT_DIR: dir } = process.env;
for (const url of [base, api, db]) assert(isLoopbackOrigin(url), "Use only a disposable loopback stack");
assert(dir, "Set E2E_ARTIFACT_DIR to a new private directory.");
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
assert.equal(fs.readdirSync(dir).length, 0, "Choose an empty proof directory");
const fx = JSON.parse(
  execFileSync(
    process.env.PYTHON || path.join(root, "backend/.venv/bin/python"),
    ["../scripts/enterprise/decision_fixture.py"],
    {
      cwd: path.join(root, "backend"),
      encoding: "utf8",
      env: { ...process.env, PYTHONPATH: [".", process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) },
    },
  ),
);
const team = fx.users,
  acc = team.owner;
assert(await grantLocalPaidAccess(acc.email));
const tubeBytes = Buffer.from(fx.tube, "base64");
const tube = createHash("sha256").update(tubeBytes).digest("hex");
const checks = [],
  errors = [],
  rec = (name, b = true) => {
    checks.push([name, !!b]);
    if (!b) throw Error(name);
  },
  save = () => fs.writeFileSync(dir + "/results.json", JSON.stringify({ checks, errors }, null, 2));

const browser = await chromium.launch({ headless: true });
const open = async (a = acc, width = 1340, height = 890) => {
  const page = await browser.newPage({ baseURL: base, viewport: { width, height }, reducedMotion: "reduce" });
  page.setDefaultTimeout(30000);
  page.on("pageerror", (err) => errors.push(err.name));
  await page.goto("/login");
  const l = await page.evaluate(
    async (a) =>
      (
        await fetch("/api/auth/login", {
          method: "POST",
          body: JSON.stringify(a),
          headers: { "Content-Type": "application/json" },
        })
      ).status,
    { email: a.email, password: a.password },
  );
  assert.equal(l, 200);
  const consent = page.getByRole("button", { name: "Decline all" });
  if (await consent.isVisible()) await consent.click();
  return page;
};
const button = (p, name) => p.getByRole("button", { name, exact: true }),
  by = (p, name) => p.getByLabel(name, { exact: true }),
  link = (p, name) => p.getByRole("link", { name, exact: true }),
  txt = (p, s) => p.getByText(s, { exact: true });
const view = async (p, n, fullPage = false) => {
  await p.screenshot({ path: dir + "/" + n + ".png", fullPage });
};
const req = async (p, endpoint, method = "GET", body = null) =>
  p.evaluate(
    async ({ endpoint, method, body }) => {
      const r = await fetch("/api/proxy/" + endpoint, {
        method,
        headers: { "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: r.status, data: await r.json().catch(() => null) };
    },
    { endpoint, method, body },
  );
let p;
try {
  p = await open();

  const clickFor = async (page, name, suffix, code = 200, method = "POST") => {
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === method && new URL(r.url()).pathname.endsWith(suffix)),
      button(page, name).click(),
    ]);
    if (response.status() !== code) console.log(name, response.status(), (await response.text()).slice(0, 170));
    rec(name + " returns " + code, response.status() === code);
    return response.json();
  };
  const section = (page, name) => page.locator("summary").filter({ hasText: name }).first();
  const noClip = async (page, width = 1280, dir = "ltr") => {
    await page.setViewportSize({ width, height: width <= 390 ? 770 : 900 });
    await page.locator("html").evaluate((e, d) => (e.dir = d), dir);
    const r = await page.evaluate(() => ({
      delta: document.documentElement.scrollWidth - innerWidth,
      clipped: [
        ...document.querySelectorAll(
          ".desk h1,.desk h2,.desk .btn,.desk .desk-label,.desk :is(b,dd,small,strong,code,dt)",
        ),
      ]
        .filter((e) => e.clientWidth && e.scrollWidth > e.clientWidth + 1)
        .map((e) => e.tagName + "." + e.className)
        .slice(0, 5),
    }));
    if (r.delta > 0 || r.clipped.length) console.log(r);
    rec("No clipped prices or text at " + width + " " + dir, r.delta <= 0 && !r.clipped.length);
  };
  p.setDefaultTimeout(7000);
  const planning = "/app/decisions/planning";
  const loadLibrary = async () => {
    await p.goto(planning);
    await link(p, "Try spare parts").waitFor();
  };
  const roll = async () => {
    const result = await clickFor(p, "Run scenario", "/planning/preview");
    await p.locator(".plan-report:visible").waitFor();
    await p.getByText("Previous result", { exact: true }).waitFor({ state: "hidden" });
    return result;
  };
  const measure = (label) => p.locator('[data-metric="' + label + '"] strong').first();
  const metric = async (label, want) => {
    await measure(label).waitFor();
    const value = await measure(label).innerText();
    if (value !== want) console.log(label, value, "wanted", want);
    rec(label + " = " + want, value === want);
  };
  await loadLibrary();
  await view(p, "library");
  await link(p, "Try spare parts").click();
  await metric("First shortage", "Day 10");
  await metric("Mill shortfall", "120 min");
  await metric("Break-even price", "$8.50 per piece");
  await metric("Estimated difference", "—");
  await view(p, "spares");
  await section(p, "Capacity and cost").click();
  await by(p, "Mill free minutes").fill("360");
  await by(p, "Assumed unit price · USD").fill("7.25");
  rec("unrun changes cannot be saved", await button(p, "Save scenario").isDisabled());
  const cheaper = await roll();
  await metric("Estimated difference", "$12.50");
  await metric("Mill shortfall", "0 min");
  rec(
    "modeled difference never booked",
    cheaper.report.sector.realized_savings == null && cheaper.report.sector.timeline[1].gap === 1,
  );
  await by(p, "Receipt day").fill("9");
  await roll();
  await metric("First shortage", "—");
  await button(p, "Schedule").click();
  await txt(p, "Shared resources · portfolio").waitFor();
  await section(p, "Shared schedule").click();
  await by(p, "Workstation window 1 end").fill("330");
  const later = await roll();
  rec(
    "a simultaneous resource conflict loses the second job",
    later.report.portfolio.booked_count === 1 && later.report.portfolio.unbooked.some((j) => j.id === "order-2"),
  );
  await p.getByText(/order-2 no longer fits/).waitFor();
  await view(p, "delay");
  await button(p, "Finance").click();
  await p.getByText(/Finance reconciliation/).waitFor();
  await p.getByRole("combobox", { name: "Group by" }).selectOption("site");
  rec(
    "two sites, one legal parent",
    later.report.portfolio.exposure.site.spend.hhi === 0.52 && later.report.portfolio.exposure.parent.spend.hhi === 1,
  );
  await p.getByRole("combobox", { name: "Measure" }).selectOption("capacity");
  await view(p, "exposure");
  await section(p, "Exception owner").click();
  await by(p, "Track an exception").check();
  for (const [name, v] of Object.entries({
    id: "EX-01",
    owner: "Scheduler",
    reason: "Maintenance hold",
    action: "Assess another site",
    escalation: "Plant lead",
    due_day: "2",
  }))
    await p.locator('[name="' + name + '"]').fill(v);
  const final = await roll();
  await by(p, "Scenario name").fill("Site X · schedule test");
  let saved = await clickFor(p, "Save scenario", "/planning/scenarios", 201);
  await txt(p, "Saved version 1").waitFor();
  rec(
    "snapshot tied to exact result",
    saved.result_sha256 === final.result_sha256 && saved.input_sha256 === final.input_sha256,
  );
  const first = await clickFor(p, "Replay version 1", "/replay");
  rec("replay matches", first.matches && !first.stale);
  await view(p, "replayed");
  await by(p, "Pieces on hand").fill("7");
  await roll();
  const rev = await clickFor(p, "Save new version", "/revisions", 201);
  rec("new version and digest", rev.version === 2 && rev.input_sha256 !== saved.input_sha256);
  await txt(p, "Saved version 2").waitFor();
  await link(p, "Previous version").click();
  await txt(p, "Saved version 1").waitFor();
  rec("historical snapshot preserved", (await clickFor(p, "Replay version 1", "/replay")).matches);
  const peer = await open(team.outside);
  await peer.goto(p.url());
  await peer.locator(".desk [role=alert]").waitFor();
  rec("Other company cannot see this scenario", !(await peer.locator(".desk").innerText()).includes("Site X"));
  await loadLibrary();
  await button(p, "Exceptions").click();
  await p.getByText(/Maintenance hold/).waitFor();
  await view(p, "exception");
  await loadLibrary();
  await link(p, "Try footwear tooling").click();
  await metric("Starts needed", "201 cycles");
  await metric("Free time", "390 min");
  await metric("Refurbish shortfall", "162 min");
  await metric("Refurbish over target", "$10.80");
  await view(p, "tooling");
  await by(p, "Shift minutes").fill("642");
  await section(p, "Tool life").click();
  await by(p, "Refurbish fee · USD").fill("79.20");
  const feasible = await roll();
  await metric("Refurbish shortfall", "0 min");
  await metric("Refurbish over target", "$0.00");
  rec(
    "recovered option remains a review",
    feasible.report.status === "review" && feasible.report.sector.options[0].plan === "review",
  );
  await view(p, "review-only");
  await by(p, "Paired yield (%)").fill("");
  const missingYield = await roll();
  await metric("Starts needed", "—");
  rec("unknown yield abstains", missingYield.report.status === "hold");
  await by(p, "Paired yield (%)").fill("90");
  await section(p, "Facility, transfer").click();
  await p.getByRole("combobox", { name: /MRSL.*result/ }).selectOption("fail");
  const held = await roll();
  rec(
    "changing only manufacturing evidence blocks",
    held.report.status === "hold" && held.report.blockers.some((b) => /MRSL|chemistry|evidence/i.test(b.message)),
  );
  await view(p, "failed-chemistry");
  await button(p, "Reset assumptions").click();
  await button(p, "Discard changes").click();
  await metric("Refurbish shortfall", "162 min");
  await button(p, "Edit all inputs").click();
  const editor = p.locator("textarea.plan-json");
  const scenario = JSON.parse(await editor.inputValue());
  const reference = scenario.tooling.uses;
  scenario.tooling.uses = Array.from({ length: 100 }, (_, i) => ({
    ...reference[i % reference.length],
    id: "S-" + i,
    style: "Fixture " + Math.floor(i / reference.length),
  }));
  await editor.fill(JSON.stringify(scenario));
  const hundred = await roll();
  rec("100 distinct tool uses retained", hundred.report.sector.use_count === 100);
  await section(p, "Styles, sizes").click();
  rec(
    "100 tool uses in result",
    (await p.locator("details").filter({ hasText: "Styles, sizes" }).locator("li").count()) === 100,
  );
  await section(p, "Styles, sizes").click();
  for (const width of [1440, 1280, 768, 390, 320]) {
    await noClip(p, width);
    if (width <= 900) {
      await button(p, "Assumptions").click();
      await noClip(p, width);
      await button(p, "Results").click();
    }
    await noClip(p, width, "rtl");
    await noClip(p, width);
    await p.locator(".plan-report").scrollIntoViewIfNeeded();
    await view(p, "plan-" + width);
  }
  await by(p, "Scenario name").fill("Hundred tool uses");
  await clickFor(p, "Save scenario", "/planning/scenarios", 201);
  await txt(p, "Saved version 1").waitFor();
  await p.reload();
  await txt(p, "Saved version 1").waitFor();
  const hundredReplay = await clickFor(p, "Replay version 1", "/replay");
  rec(
    "100 uses replayed identically after reload",
    hundredReplay.matches && hundredReplay.report.sector.use_count === 100,
  );
  assert.deepEqual(errors, []);
  console.log("Verified", checks.length, "browser checks");
} catch (e) {
  if (p) await view(p, "failure").catch(() => {});
  console.error(
    e.name,
    e.stack
      ?.split("\n")
      .slice(0, 7)
      .join("\n")
      .replace(/[a-z0-9._-]+@example\.test/gi, "[test account]")
      .slice(0, 550),
  );
  process.exitCode = 1;
} finally {
  save();
  await browser.close();
}
