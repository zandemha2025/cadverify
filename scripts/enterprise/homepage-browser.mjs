// Anonymous entry on a disposable V4 site. Never submit a file or create an account.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import { isLoopbackOrigin } from "../e2e/local-admin-api-key.mjs";
import {
  checkNoFileControls,
  checkPasswordSignup,
  checkPublicNavigation,
  checkPublicPage,
  watchPublicFiles,
} from "../e2e/public-site-journey.mjs";

const { chromium } = createRequire(new URL("../../frontend/package.json", import.meta.url))("playwright-core");
const { APP_URL: base, E2E_ARTIFACT_DIR: dir } = process.env;
assert(isLoopbackOrigin(base));
assert(dir);
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
assert.equal(fs.readdirSync(dir).length, 0);
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({
  baseURL: base,
  serviceWorkers: "block",
  reducedMotion: "no-preference",
  viewport: { width: 1280, height: 900 },
});
page.setDefaultTimeout(9500);
const errors = [], checks = [];
const marker = "fixture-gearbox-27B";
const finishPublic = watchPublicFiles(page);
let writes = 0, exposed = false, tracking = false;
page.on("pageerror", (error) => errors.push(error.name));
await page.route("**/*", (route) => {
  const req = route.request();
  const url = new URL(req.url());
  if (url.href.includes(marker) || req.postDataBuffer()?.includes(marker)) exposed = true;
  if (/posthog|rb2b|reb2b|sentry|ddwl4m2hdecbv/.test(url.hostname)) tracking = true;
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method())) {
    writes++;
    return route.abort();
  }
  return url.origin === base ? route.continue() : route.abort();
});
const record = (name, pass) => {
  checks.push([name, !!pass]);
  assert(pass, name);
};
const shot = (name) => page.screenshot({ path: dir + "/" + name + ".png", animations: "disabled" });
const button = (name) => page.getByRole("button", { name, exact: true });
const link = (scope, name) => scope.getByRole("link", { name, exact: true });
const activate = async (target) => {
  await target.focus();
  await page.keyboard.press("Enter");
};
const main = page.getByRole("main");
const entry = main.locator('section[aria-labelledby="site-title"]');
const primary = link(entry, "Create account");
const privacy = page.getByRole("dialog", { name: "Privacy choices" });
const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("scalecad_privacy_choices_v3")));
const reachable = () => primary.evaluate((element) => {
  const box = element.getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return box.height >= 44 && box.top >= 0 && box.bottom <= innerHeight && box.left >= 0
    && box.right <= innerWidth + 1 && element.contains(hit)
    && document.documentElement.scrollWidth <= innerWidth + 1
    && [...document.querySelectorAll("main h1,main h2,main p,main summary,main button")].every((el) => {
      const bounds = el.getBoundingClientRect();
      return !el.clientWidth || (el.scrollWidth <= el.clientWidth + 1 && bounds.left >= -1 && bounds.right <= innerWidth + 1);
    });
});
try {
  const response = await page.goto("/");
  record("Homepage comes from the selected build", response.status() === 200
    && response.headers()["x-proofshape-build"] === process.env.NEXT_PUBLIC_BUILD_SHA
    && /^[0-9a-f]{40}$/.test(process.env.NEXT_PUBLIC_BUILD_SHA));
  await checkPublicPage(page, "/");
  await checkPublicNavigation(page);
  await page.evaluate(() => document.fonts.ready);
  record("No unsolicited tracking dialog or choice", await privacy.isHidden() && await stored() === null && !tracking);
  const description = await page.locator('meta[name="description"]').getAttribute("content");
  record("One account action in the introduction without samples or sales links", await primary.count() === 1
    && await primary.getAttribute("href") === "/signup"
    && !/\b(?:pricing|plans|developers|samples?)\b|\$7,500|\$149\b/i.test(
      [await page.title(), description, await page.locator("body").innerText()].join(" ")));
  record("File handling is linked before signup", await link(entry, "How your files are handled").getAttribute("href") === "/security"
    && /No credit card required/.test(await entry.innerText()));
  for (const path of ["/pricing", "/plans", "/developers", "/sample?view=design"]) {
    const response = await page.request.get(new URL(path, base).href, { maxRedirects: 0 });
    const target = new URL(response.headers().location, base);
    record(path + " retires to the local homepage", response.status() === 308 && target.origin === base && target.pathname === "/");
  }
  const cancelled = await page.request.get(base + "/pricing?checkout=cancelled", { maxRedirects: 0 });
  const billing = new URL(cancelled.headers().location, base);
  record("A canceled V4 checkout returns to billing", cancelled.status() === 307
    && billing.origin === base && billing.pathname === "/app/account/billing");
  for (const [width, height] of [[1440, 900], [1280, 850], [768, 1024], [390, 844], [320, 568]]) {
    await page.setViewportSize({ width, height });
    for (const direction of ["ltr", "rtl"]) {
      await page.evaluate((dir) => {
        document.documentElement.dir = dir;
        window.scrollTo({ top: 0, behavior: "instant" });
      }, direction);
      record(width + " " + direction + " keeps account creation readable and reachable", await reachable());
      if (direction === "ltr" && [320, 1280].includes(width)) await shot("entry-" + width);
    }
  }
  await page.evaluate(() => { document.documentElement.dir = "ltr"; });
  const toggle = button("Open navigation");
  await activate(toggle);
  const nav = await checkPublicNavigation(page);
  const security = nav.getByRole("link", { name: "Security", exact: true });
  record("Narrow navigation opens with the keyboard", await button("Close navigation").getAttribute("aria-expanded") === "true");
  await security.focus();
  await page.keyboard.press("Escape");
  await toggle.waitFor();
  record("Escape returns focus to the menu button", await nav.isHidden() && await toggle.evaluate((el) => document.activeElement === el));
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [width, height] of [[844, 390], [390, 844], [1280, 850]]) {
    await page.setViewportSize({ width, height });
    await primary.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    record(width + " reduced motion keeps account creation usable", await reachable()
      && await page.locator("main").evaluate((el) => !el.getAnimations({ subtree: true }).some((a) => a.playState === "running")));
    if (width === 844) await shot("landscape");
  }
  await activate(link(entry, "Watch demo"));
  const dialog = page.getByRole("dialog", { name: "Inside ScaleCAD" });
  await dialog.waitFor();
  record("The demo offers local video, captions and a direct signup", await dialog.locator("video").getAttribute("src") === "/tour/inside-scalecad.mp4"
    && await dialog.locator('track[kind="captions"]').getAttribute("src") === "/tour/inside-scalecad.vtt"
    && await link(dialog, "Create account").getAttribute("href") === "/signup");
  await activate(link(dialog, "Explore the steps"));
  await page.waitForURL(base + "/#how-it-works");
  await dialog.waitFor({ state: "hidden" });
  const stories = main.locator("#how-it-works");
  record("The demo opens four decisions with the limits of the example", await stories.locator("article").count() === 4
    && /one printer and typical rates.*shop settings will change/i.test(await stories.innerText()));
  await checkNoFileControls(page);
  for (const [question, detail, href] of [
    ["Which file do I need?", /STEP, STL or IGES.*After you sign in.*upload.*workspace.*Design Studio/i, "/platform"],
    ["What happens the first time I sign in?", /workspace.*requires phone verification.*code before your first check/i],
    ["Can I start without shop rates or a supplier quote?", /typical rates.*assumptions.*replace/i, "/method"],
    ["Can I use an estimate as a quote?", /supplier still needs to confirm the price and delivery date/i, "/teams/sourcing"],
    ["Can we review a whole parts list?", /eligible work account or a pilot/i, "/pilot"],
  ]) {
    const item = page.locator("main details").filter({ hasText: question });
    await activate(item.locator("summary"));
    const answer = item.locator("p");
    await answer.waitFor();
    record(question + " opens from the keyboard", detail.test(await answer.innerText())
      && (!href || await item.getByRole("link").getAttribute("href") === href));
  }
  const trust = main.locator('section[aria-labelledby="before"]');
  const terms = (await trust.innerText()).replace(/\s+/g, " ");
  const audience = "A work email alone doesn’t give coworkers access. Everyone in your workspace can see standard saved parts and costs. Controlled parts may need extra permission.";
  record("Upload permission and server access are clear before signup",
    terms.includes("without uploading a file. Check which workspace is open. Only upload designs you can share with its members and ScaleCAD.")
    && terms.includes(audience)
    && terms.includes("Anyone with a public link can open what it shares. Server operators can access storage."));
  record("Saved files, training and deletion limits are explained", /processes files on its servers.*aren.t used to train.*retention rules can block deletion.*Admins can delete.*Backups, audit records and downloaded copies/i.test(terms));
  await activate(link(trust, "File handling and security"));
  await page.waitForURL(base + "/security");
  await checkPublicPage(page, "/security");
  const intro = (await main.locator("article header").innerText()).replace(/\s+/g, " ");
  record("Security explains who can see saved designs", intro.includes(audience)
    && intro.includes("Only upload files you have permission to share.")
    && await link(main, "Privacy requests").getAttribute("href") === "/privacy#retention");
  await activate(link(page.getByRole("banner"), "ScaleCAD home"));
  await page.waitForURL(base + "/");
  await checkPublicPage(page, "/");
  await activate(button("Privacy choices"));
  await privacy.waitFor();
  const analytics = privacy.getByRole("checkbox", { name: /Product analytics/ });
  const recordings = privacy.getByRole("checkbox", { name: /Session recordings/ });
  record("Recording depends on explicit analytics consent", await privacy.getByRole("checkbox").count() === 3
    && await privacy.getByRole("checkbox", { checked: true }).count() === 0 && await recordings.isDisabled());
  await analytics.check();
  await recordings.check();
  await page.keyboard.press("Escape");
  await privacy.waitFor({ state: "hidden" });
  record("Escaping the draft does not grant consent", await stored() === null);
  await activate(button("Privacy choices"));
  await privacy.getByRole("button", { name: "Decline all" }).click();
  await privacy.waitFor({ state: "hidden" });
  const choices = await stored();
  record("Declining leaves all three processors off", choices?.analytics === false
    && choices.recordings === false && choices.visitors === false && !tracking);

  await page.setViewportSize({ width: 390, height: 844 });
  await primary.evaluate((element, marker) => {
    element.scrollIntoView({ block: "center", behavior: "instant" });
    const transfer = new DataTransfer();
    transfer.items.add(new File([marker], "علبة-試験-" + marker + "-Gehäusedeckel.STP"));
    element.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
  }, marker);
  const noPendingPart = () => page.evaluate(async (marker) =>
    !document.body.textContent.includes(marker) && !location.href.includes(marker)
      && !JSON.stringify([localStorage, sessionStorage]).includes(marker)
      && !(await indexedDB.databases()).some(db => db.name === "scalecad-pending-part"), marker);
  await checkNoFileControls(page);
  record("A synthetic file drop does not start an upload or account flow",
    new URL(page.url()).pathname === "/" && await noPendingPart() && writes === 0);

  await activate(primary);
  await page.waitForURL(base + "/signup");
  await checkPasswordSignup(page);
  const signup = page.getByRole("button", { name: "Create account", exact: true, disabled: false });
  await signup.waitFor();
  record("Keyboard entry opens the two-field signup without a staged part", await noPendingPart()
    && await signup.getAttribute("form") === "v4-signup" && writes === 0);
  record("The signup form links to the account privacy notice", await link(page, "Account privacy").getAttribute("href") === "/privacy#collect");
  await shot("signup-390");
  await activate(link(page, "Have an account? Sign in"));
  await page.waitForURL(base + "/login");
  await page.getByLabel("Password", { exact: true }).waitFor();
  await checkNoFileControls(page);
  record("Returning visitors can sign in without supplying a design", await noPendingPart()
    && await link(page, "Who can see your files?").getAttribute("href") === "/security#who" && writes === 0);
  await activate(link(page, "New here? Create an account"));
  await page.waitForURL(base + "/signup");
  await checkPasswordSignup(page);
  await signup.waitFor();
  record("Signup stays empty after switching back from sign-in", await noPendingPart()
    && await page.locator("form input").evaluateAll(inputs => inputs.every(input => !input.value)));
  const saved = await stored();
  record("Declining still applies after the account round trip",
    saved?.analytics === false && saved.recordings === false && saved.visitors === false);
  finishPublic();
  record("No file, account request or telemetry before consent", writes === 0 && !tracking && !exposed);
  record("No page errors", errors.length === 0);
  console.log("Verified", checks.length, "anonymous homepage checks");
} catch (error) {
  await shot("failure").catch(() => {});
  throw error;
} finally {
  fs.writeFileSync(dir + "/results.json", JSON.stringify({ checks, errors }, null, 2));
  await browser.close();
}
