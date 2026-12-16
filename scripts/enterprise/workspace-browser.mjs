// Run with an isolated database, a V4 production build and no real email or CAD.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { grantLocalPaidAccess, isLoopbackOrigin } from "../e2e/local-admin-api-key.mjs";
import { recordLinkMask, redactRecordLinks } from "../e2e/record-link-validation.mjs";
import { recordCheck } from "./browser-check.mjs";
const root = fileURLToPath(new URL("../../", import.meta.url));
const { chromium } = createRequire(new URL("../../frontend/package.json", import.meta.url))("playwright-core");
const { APP_URL: base, API_URL: api, DATABASE_URL: db, E2E_ARTIFACT_DIR: dir } = process.env;

for (const url of [base, api, db]) assert(isLoopbackOrigin(url), "Use only a disposable loopback stack");
assert(dir, "Set E2E_ARTIFACT_DIR to a new private directory.");
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
assert.equal(fs.readdirSync(dir).length, 0, "Choose an empty proof directory");

export async function checkWorkspace(
  run,
  { secondOrganization = false, desktopZoom = false, headed = false, practice = false } = {},
) {
  if (headed && !practice) throw Error("Only the local practice session opens an interactive browser.");
  const fx = JSON.parse(
    execFileSync(
      process.env.PYTHON || path.join(root, "backend/.venv/bin/python"),
      ["../scripts/enterprise/decision_fixture.py", ...(secondOrganization ? ["--second-organization"] : [])],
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
    rec = (name, result) => recordCheck(checks, name, result),
    save = () => fs.writeFileSync(dir + "/results.json", JSON.stringify({ checks, errors }, null, 2));

  const browser = await chromium.launch({ headless: !headed });
  let desktop;
  const open = async (a = acc, width = 1340, height = 890) => {
    let page;
    if (desktopZoom && !desktop) {
      const { nativeZoom } = await import("./native-zoom.mjs");
      desktop = await nativeZoom(chromium, base);
      page = desktop.page;
    } else {
      const profile = await browser.newContext({
        baseURL: base,
        viewport: headed ? null : { width, height },
        reducedMotion: "reduce",
        ...(practice ? { serviceWorkers: "block" } : {}),
      });
      if (practice) {
        const local = new Set([new URL(base).origin, new URL(api).origin]);
        await profile.route("**/*", (route) =>
          local.has(new URL(route.request().url()).origin) ? route.continue() : route.abort("blockedbyclient"),
        );
        await profile.routeWebSocket("**/*", (socket) => socket.close());
      }
      page = await profile.newPage();
    }
    page.setDefaultTimeout(30000);
    const watch = (tab) => tab.on("pageerror", (err) => errors.push(err.name));
    watch(page);
    page.context().on("page", watch);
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
  // Native tab zoom changes CSS pixels. Capture the rendered surface so that
  // Playwright cannot clip the frame to the smaller layout viewport.
  const captureViewport = async (page, name) => {
    const camera = await page.context().newCDPSession(page);
    try {
      const { data } = await camera.send("Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
        captureBeyondViewport: false,
      });
      const frame = Buffer.from(data, "base64");
      fs.writeFileSync(dir + "/" + name + ".png", frame);
      return { width: frame.readUInt32BE(16), height: frame.readUInt32BE(20) };
    } finally {
      await camera.detach();
    }
  };
  const view = async (p, n, fullPage = false) => {
    if (!fullPage && p === desktop?.page) return captureViewport(p, n);
    await p.screenshot({ path: dir + "/" + n + ".png", fullPage, mask: [recordLinkMask(p)] });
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
      if (response.status() !== code) console.log(name, "unexpected HTTP status", response.status());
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
    await run({
      p,
      rec,
      team,
      acc,
      open,
      button,
      by,
      link,
      txt,
      view,
      captureViewport,
      req,
      fx,
      tubeBytes,
      tube,
      dir,
      base,
      api,
      clickFor,
      section,
      noClip,
      zoom: desktop?.zoom,
    });
    assert.deepEqual(errors, []);
    console.log("Verified", checks.length, "browser checks");
  } catch (e) {
    if (p) await view(p, "failure").catch(() => {});
    console.error(
      e.name,
      redactRecordLinks(e.stack ?? "")
        .split("\n")
        .slice(0, 7)
        .join("\n")
        .replace(/[a-z0-9._-]+@example\.test/gi, "[test account]")
        .slice(0, 550),
    );
    process.exitCode = 1;
  } finally {
    save();
    await desktop?.close();
    await browser.close();
  }
}
