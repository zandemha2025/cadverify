// Exercise the real browser + exchange + session with an unsent one-use link.
// No mailbox, provider, route mocks, trace files or response bodies in evidence.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const root = new URL("../../", import.meta.url);
const out = new URL(".gstack/qa-reports/website-redesign/account-landing/", root);
const base = "http://localhost:3000";
const verify = base + "/magic/verify";
const exchange = base + "/api/auth/magic/exchange";
const home = base + "/app";
const profile = base + "/api/auth/profile";

export function accountMatches(account, count, user) {
  if (count === 0) return account === null;
  return typeof account?.user === "string" && /^[1-9]\d*$/.test(account.user) && (!user || user === account.user) &&
    account.passwordless === true && account.provisions === 1 && account.logins === count &&
    account.keys === 0 && account.keyEvents === 0;
}

export function redirectOnly(body) {
  return body && Object.keys(body).length === 1 && ["/verify", "/app"].includes(body.redirect);
}

// A pass-through request keeps the exact exchange response available until
// inspection finishes, without waiting on the navigation it triggers.
export async function forwardExchange(route, observe) {
  const response = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 30_000 });
  observe({
    status: response.status(),
    noStore: !!response.headers()["cache-control"]?.includes("no-store"),
    redirectOnly: !!redirectOnly(await response.json()),
  });
  await route.fulfill({ response });
}

export function safeFrame(url, text) {
  return [verify, home].includes(url) &&
    !/@|landing-[0-9a-f]+|[A-Za-z0-9_-]{64}|cv_live_|dash_session|cv_mint_once|token=|bearer\s|api key/i.test(text);
}

// AuthProvider records timezone and consent after a session is established.
// Without consent no campaign, link, email, key or session data belongs here.
export function limitedProfile(body) {
  return body && Object.keys(body).sort().join(",") === "analytics_consent,timezone,utm_campaign,utm_medium,utm_source" &&
    body.analytics_consent === false && body.utm_campaign === "" && body.utm_medium === "" && body.utm_source === "" &&
    body.timezone === "UTC";
}

function fixture(email, action, expectedUser = null) {
  const result = spawnSync("backend/.venv/bin/python", ["-B", "scripts/e2e/account-landing.py"], {
    cwd: root, input: JSON.stringify({ email, action, expectedUser }),
    stdio: ["pipe", "ignore", "ignore", "pipe"], timeout: 20_000, maxBuffer: 4096,
  });
  assert.equal(result.status, 0);
  return JSON.parse(result.output[3].toString());
}

async function frame(page, target, name, proof) {
  await page.evaluate(() => document.fonts.ready);
  assert(safeFrame(page.url(), await target.innerText()));
  assert(await target.evaluate(el => !el.querySelector("input:not([type=file]),textarea") &&
    [...el.querySelectorAll("input")].every(input => !input.value)));
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  const bytes = await target.screenshot({ animations: "disabled" });
  await writeFile(new URL(name + ".png", out), bytes);
  proof.frames.push({ name, sha256: createHash("sha256").update(bytes).digest("hex") });
}

async function attempt(browser, proof, email, token, stage, user) {
  const replay = stage === "replay";
  const mobile = stage === "new";
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
  const context = await browser.newContext({
    baseURL: base, timezoneId: "UTC", viewport, hasTouch: mobile, reducedMotion: "reduce", serviceWorkers: "block",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(45_000);
  let receipt;
  let confirmed = false, posts = 0, profiles = 0;
  const failures = [];
  const visits = [];
  proof.failures = failures;
  // Remember even an immediately dismissed reveal across the document change.
  await page.addInitScript(() => {
    new MutationObserver(changes => {
      for (const change of changes) {
        for (const node of change.type === "characterData" ? [change.target] : change.addedNodes) {
          if (node.matches?.("script,style") || node.parentElement?.closest("script,style")) continue;
          if (/cv_live_[a-z0-9]{8}_[a-z0-9]{32}|save your api key|copy api key/i.test(node.textContent ?? ""))
            sessionStorage.setItem("key-reveal-seen", "1");
        }
      }
    }).observe(document, { childList: true, characterData: true, subtree: true });
  });
  await context.route("**/*", async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== base) return route.abort();
    if (url.href === profile && req.method() === "POST" && confirmed && !replay &&
        visits.at(-1) === "/app" && !req.headers().referer?.includes(token) &&
        !req.postData()?.includes(token) && limitedProfile(req.postDataJSON())) {
      profiles++;
      return route.continue();
    }
    if (url.pathname.includes(token) || url.search.includes(token) ||
        req.headers().referer?.includes(token) || url.pathname.startsWith("/api/proxy/keys") ||
        (url.pathname.startsWith("/api/auth/") && req.method() === "POST" && url.href !== exchange)) {
      failures.push("unexpected request or unsafe URL");
      return route.abort();
    }
    if (url.href === exchange) {
      posts++;
      if (!confirmed || posts !== 1 || req.method() !== "POST" || req.postData() !== JSON.stringify({ token })) {
        failures.push("unexpected exchange body or order");
        return route.abort();
      }
      try {
        return await forwardExchange(route, result => { receipt = result; });
      } catch {
        failures.push("exchange response unavailable");
        return route.abort();
      }
    }
    if (req.isNavigationRequest()) visits.push(url.pathname);
    return route.continue();
  });
  page.on("pageerror", () => failures.push("page error"));
  page.on("response", r => {
    if (r.status() >= 500) failures.push("service error");
    if (r.url() === profile && !r.ok()) failures.push("profile refused");
  });
  const getKeys = () => context.request.get("/api/proxy/keys", { maxRedirects: 0 });
  try {
    proof.current = stage + " link confirmation";
    const opened = await page.goto(verify + "#token=" + token);
    assert.equal(opened.status(), 200);
    assert.equal(opened.headers()["x-proofshape-build"], proof.commit);
    const proceed = page.getByRole("button", { name: "Continue", exact: true });
    await proceed.waitFor();
    assert(page.url() === verify && posts === 0);
    assert.equal((await getKeys()).status(), 401);
    assert(accountMatches(fixture(email, "inspect"), user ? 1 : 0, user));
    if (!replay) await frame(page, page.getByRole("region", { name: "Finish signing in" }), stage + "-continue", proof);

    proof.current = stage + " exchange";
    confirmed = true;
    const [reply, synced] = await Promise.all([
      page.waitForResponse(r => r.url() === exchange && r.request().method() === "POST"),
      replay ? null : page.waitForResponse(r => r.url() === profile && r.request().method() === "POST"),
      mobile ? proceed.tap() : proceed.click(),
    ]);
    assert(receipt?.noStore);
    assert.equal(reply.status(), receipt.status);
    assert.equal(receipt.status, replay ? 400 : 200);
    proof.current = stage + (replay ? " refusal" : " workspace");
    if (replay) {
      await page.getByRole("heading", { name: "Link expired or used" }).waitFor();
      assert(page.url() === verify);
      assert.equal((await getKeys()).status(), 401);
      await frame(page, page.getByRole("region", { name: "Link expired or used" }), "replay-refused", proof);
    } else {
      assert(receipt.redirectOnly);
      assert(synced.ok());
      await page.waitForURL(home);
      await page.getByRole("heading", { name: "Check your first part" }).waitFor();
      await page.getByRole("button", { name: "Account: " + email, includeHidden: true }).waitFor({ state: "attached" });
      const drop = page.getByTestId("home-drop");
      await drop.locator('input[type="file"]:enabled').waitFor({ state: "attached" });
      assert(page.url() === home);
      const keys = await getKeys();
      assert.equal(keys.status(), 200);
      const list = await keys.json();
      assert(Array.isArray(list) && list.length === 0);
      await frame(page, drop, stage + "-workspace", proof);
    }

    proof.current = stage + " account and key audit";
    const cookies = await context.cookies();
    const sessions = cookies.filter(c => c.name === "dash_session");
    assert(replay ? !sessions.length : sessions.length === 1 && sessions[0].httpOnly);
    assert(!cookies.some(c => c.name === "cv_mint_once" || c.value.includes("cv_live_")));
    assert(await page.evaluate(() => !sessionStorage.getItem("key-reveal-seen")
      && !/cv_live_|save your api key|copy api key/i.test(document.body.innerText)
      && !document.cookie.includes("dash_session") && ![localStorage, sessionStorage].some(store =>
        Object.values(store).some(value => value.includes("cv_live_")))));
    assert.deepEqual(visits, replay ? ["/magic/verify"] : ["/magic/verify", "/app"]);
    assert.equal(posts, 1);
    assert.deepEqual(failures, []);
    assert(replay ? profiles === 0 : profiles >= 1);
    const account = fixture(email, "inspect");
    assert(accountMatches(account, stage === "returning" ? 2 : 1, user));
    proof.checks.push({
      stage, viewport, visits: [...visits], status: receipt.status, session: !replay, revealSeen: false,
      profiles, provisions: account.provisions, logins: account.logins, keys: account.keys, keyEvents: account.keyEvents,
    });
    return account.user;
  } finally {
    await context.close();
  }
}

async function main() {
  const { disposable } = await import("./workspace-privacy.mjs");
  if (!disposable(process.env) || !process.env.MAGIC_LINK_SECRET || process.env.DEBUG || process.env.PWDEBUG)
    throw new Error("Isolated conversion runner required");
  const proof = { commit: process.env.GITHUB_SHA, checks: [], frames: [], current: "Prepare unsent link", passed: false };
  await mkdir(out, { recursive: true });
  let browser;
  try {
    const email = "landing-" + randomBytes(16).toString("hex") + "@example.com";
    const first = fixture(email, "issue");
    const { chromium } = await import("playwright-core");
    browser = await chromium.launch({
      channel: "chrome", args: ["--no-sandbox", "--disable-dev-shm-usage"],
      env: { HOME: process.env.HOME, PATH: process.env.PATH },
    });
    const user = await attempt(browser, proof, email, first, "new");
    await attempt(browser, proof, email, first, "replay", user);
    proof.current = "Prepare returning link";
    const second = fixture(email, "issue", user);
    assert(first !== second);
    await attempt(browser, proof, email, second, "returning", user);
    proof.passed = true;
  } catch (error) {
    proof.failedAt = error.stack?.match(/account-landing\.mjs:\d+:\d+/g) ?? [];
    console.error("Account verification stopped during " + proof.current, proof.failedAt);
    process.exitCode = 1;
  } finally {
    await browser?.close();
    await writeFile(new URL("evidence.json", out), JSON.stringify(proof, null, 2) + "\n");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error("Account verification requires the isolated conversion job and a writable proof directory.");
    process.exitCode = 1;
  });
}
