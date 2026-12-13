// Anonymous entry on a disposable V4 site. Never submit a file or create an account.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import { isLoopbackOrigin } from "../e2e/local-admin-api-key.mjs";
import { checkPublicNavigation, checkPublicPage } from "../e2e/public-site-journey.mjs";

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
let writes = 0, exposed = false, tracking = false;
page.on("pageerror", (error) => errors.push(error.name));
await page.route("**/*", (route) => {
  const req = route.request();
  const url = new URL(req.url());
  if (url.href.includes(marker) || req.postDataBuffer()?.includes(marker)) exposed = true;
  if (/posthog|reb2b|sentry/.test(url.hostname)) tracking = true;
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
const shot = (name) => page.screenshot({ path: dir + "/" + name + ".png" });
const button = (name) => page.getByRole("button", { name, exact: true });
const activate = async (target) => {
  await target.focus();
  await page.keyboard.press("Enter");
};
const primary = button("Check my part");
const reachable = () => primary.evaluate((element) => {
  const box = element.getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return box.height >= 44 && box.top >= 0 && box.bottom <= innerHeight && element.contains(hit)
    && document.documentElement.scrollWidth <= innerWidth + 1
    && [...document.querySelectorAll("main h1,main h2,main p,main summary,main button")].every((el) => {
      const bounds = el.getBoundingClientRect();
      return !el.clientWidth || (el.scrollWidth <= el.clientWidth + 1 && bounds.left >= -1 && bounds.right <= innerWidth + 1);
    });
});
try {
  await page.goto("/");
  await checkPublicPage(page, "/");
  await checkPublicNavigation(page);
  await page.evaluate(() => document.fonts.ready);
  record("One anonymous file action without public offers", await primary.count() === 1
    && !/\b(?:pricing|plans|developers|samples?)\b|\$7,500|\$149\b/i.test(await page.locator("body").innerText()));
  record("Formats and local handling are announced before selection",
    await primary.getAttribute("aria-describedby") === "file-types file-use"
      && /STEP, STL or IGES.*100 MB/.test(await page.locator("#file-types").innerText())
      && /stays in this browser until you sign in/.test(await page.locator("#file-use").innerText()));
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
      await page.evaluate((dir) => { document.documentElement.dir = dir; window.scrollTo(0, 0); }, direction);
      record(width + " " + direction + " keeps the picker readable and reachable", await reachable());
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
    record(width + " reduced motion keeps the picker usable", await reachable()
      && await page.locator("main").evaluate((el) => !el.getAnimations({ subtree: true }).some((a) => a.playState === "running")));
    if (width === 844) await shot("landscape");
  }
  for (const [question, detail, href] of [
    ["Which file do I need?", /Export one part.*STEP, STL or IGES.*sign in first/i],
    ["What happens to my file?", /sign in before.*server.*workspace.*permission/i, "/security"],
    ["Is the estimate a quote?", /^No\..*quantity and rates.*assumptions.*supplier/i, "/method"],
  ]) {
    const item = page.locator("main details").filter({ hasText: question });
    await activate(item.locator("summary"));
    const answer = item.locator("p");
    await answer.waitFor();
    record(question + " opens from the keyboard", detail.test(await answer.innerText())
      && (!href || await item.getByRole("link").getAttribute("href") === href));
  }
  const privacy = page.getByRole("dialog", { name: "Privacy choices" });
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("scalecad_privacy_choices_v3")));
  record("No unsolicited tracking dialog or choice", await privacy.isHidden() && await stored() === null);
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
  const choose = async (file) => {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), activate(primary)]);
    assert(!chooser.isMultiple());
    await chooser.setFiles(file);
  };
  const issue = page.locator("#file-issue");
  for (const [name, buffer, expected] of [
    ["empty.stl", Buffer.alloc(0), /file is empty/],
    ["drawing.pdf", Buffer.from("local fixture"), /Choose a STEP, STL or IGES file/],
  ]) {
    await choose({ name, mimeType: "application/octet-stream", buffer });
    await issue.filter({ hasText: expected }).waitFor();
    record(name + " fails locally and permits retry", await primary.isEnabled()
      && (await primary.getAttribute("aria-describedby")).split(" ").includes("file-issue")
      && new URL(page.url()).pathname === "/" && writes === 0);
  }
  await shot("recoverable-error");
  const file = "علبة-試験-" + marker + "-Gehäusedeckel-Bearbeitungszentrum-Revision-14.STP";
  await choose({ name: file, mimeType: "application/octet-stream", buffer: Buffer.from("ISO-10303-21;\n" + marker) });
  const held = page.getByText(file, { exact: true });
  const verifyHeld = async (path) => {
    await page.waitForURL(base + path);
    await held.waitFor();
    record(path + " keeps the selected part private and readable", await held.evaluate((el) =>
      !!el.closest("[data-private]") && document.documentElement.scrollWidth <= innerWidth + 1
      && el.getBoundingClientRect().right <= innerWidth + 1 && el.getBoundingClientRect().left >= -1));
  };
  await verifyHeld("/signup");
  await shot("held-signup");
  await activate(page.getByRole("link", { name: "Have an account? Sign in", exact: true }));
  await verifyHeld("/login");
  await activate(button("Remove"));
  await held.waitFor({ state: "hidden" });
  await activate(page.getByRole("link", { name: "New here? Create an account", exact: true }));
  await page.waitForURL(base + "/signup");
  await page.getByRole("button", { name: "Create account", exact: true, disabled: false }).waitFor();
  record("Removed parts do not reappear on signup", await held.isHidden() && await button("Remove").isHidden());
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
