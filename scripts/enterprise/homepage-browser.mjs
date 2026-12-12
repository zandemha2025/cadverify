// Verify the actual emitted keyframes and the public process list without a signed-in session.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import { isLoopbackOrigin } from "../e2e/local-admin-api-key.mjs";
const { chromium } = createRequire(new URL("../../frontend/package.json", import.meta.url))("playwright-core");
const { APP_URL: base, E2E_ARTIFACT_DIR: dir } = process.env;
assert(isLoopbackOrigin(base));
assert(dir);
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
assert.equal(fs.readdirSync(dir).length, 0);
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({
  baseURL: base,
  reducedMotion: "no-preference",
  viewport: { width: 1280, height: 900 },
});
page.setDefaultTimeout(9500);
const errors = [],
  checks = [];
page.on("pageerror", (e) => errors.push(e.name));
await page.route("**/*", (r) => (new URL(r.request().url()).origin === base ? r.continue() : r.abort()));
const record = (name, pass) => {
  checks.push([name, !!pass]);
  if (!pass) console.log("Failure", name);
};
const shot = async (label) => await page.screenshot({ path: dir + "/" + label + ".png" });
const named = (name) => page.getByRole("button", { name, exact: true });
try {
  await page.goto("/");
  await named("Decline all").click();
  await named("Decline all").waitFor({ state: "hidden" });
  const rail = page.getByRole("region", { name: "Processes ScaleCAD checks" });
  const list = rail.getByRole("list").first();
  await rail.scrollIntoViewIfNeeded();
  await page.mouse.move(10, 10);
  await page.evaluate(() => document.fonts.ready);
  const frames = async (key) =>
    page
      .locator(".precise ." + key)
      .first()
      .evaluate((e) => e.getAnimations().map((a) => [a.animationName, a.effect.getKeyframes().length]));
  for (const key of ["rise", "marquee", "panel-in", "grow", "inview"]) {
    const clip = await frames(key);
    record(
      key + " has real keyframes",
      clip.some(([name, n]) => name?.startsWith("precise-") && n >= 2),
    );
  }
  const running = await list.evaluate(async (el) => {
    const start = el.getBoundingClientRect().left;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return start !== el.getBoundingClientRect().left;
  });
  record("List position changes", running);
  await shot("desktop-moving");
  if (await named("Show all").count()) {
    const showAll = named("Show all");
    await showAll.focus();
    await page.keyboard.press("Enter");
    await named("Resume").waitFor();
    record("Keyboard stops list", (await frames("marquee")).length === 0);
    for (const w of [1440, 1280, 768, 390, 320]) {
      await page.setViewportSize({ width: w, height: w < 400 ? 800 : 900 });
      await rail.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
      for (const dir of ["ltr", "rtl"]) {
        await page.locator("html").evaluate((el, dir) => (el.dir = dir), dir);
        const r = await rail.evaluate((el) => {
          const box = el.getBoundingClientRect(),
            items = [...el.querySelectorAll("li")].filter((i) => i.clientWidth > 0),
            button = el.querySelector("button").getBoundingClientRect();
          return {
            count: items.length,
            inline:
              document.documentElement.scrollWidth <= innerWidth &&
              new Set(items.map((i) => i.textContent)).size === 21 &&
              items.every((i) => {
                const b = i.getBoundingClientRect();
                return (
                  document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest("li") === i &&
                  b.left >= box.left &&
                  b.right <= box.right &&
                  b.bottom <= box.bottom &&
                  b.top >= button.bottom &&
                  i.scrollWidth <= i.clientWidth + 1
                );
              }),
          };
        });
        record(w + " " + dir + " fits all 21 unique processes", r.count === 21 && r.inline);
        if ((w === 320 || w === 1280) && dir === "ltr") await shot("all-" + w);
      }
    }
    await page.locator("html").evaluate((el) => (el.dir = "ltr"));
    await named("Resume").focus();
    await page.keyboard.press("Space");
    await showAll.waitFor();
    record("Keyboard resumes list", (await frames("marquee")).length === 1);
    await page.setViewportSize({ width: 1280, height: 850 });
    await named("Watch it again").click();
    await page.locator(".precise .scan").waitFor();
    record(
      "Replay scanner has keyframes",
      (await frames("scan")).some(([name, n]) => name === "precise-scan" && n === 4),
    );
    await named("Watch it again").waitFor();
    record("Replay returns to results", !(await page.locator(".precise .scan").count()));
  } else record("Keyboard pause and view all control", false);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 840 });
    await rail.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    const still = await rail.evaluate((el) => ({
      count: [...el.querySelectorAll("li")].filter(
        (i) =>
          i.clientWidth > 0 && i.getBoundingClientRect().left >= 0 && i.getBoundingClientRect().right <= innerWidth,
      ).length,
      running: el.getAnimations({ subtree: true }).length,
    }));
    record(
      width + " reduced motion stationary and complete",
      still.running === 0 && still.count === 21 && !(await named("Show all").isVisible()),
    );
    record(width + " no inactive replay control", !(await named("Watch it again").isVisible()));
    if (width === 390) await shot("reduced-motion");
  }
  assert.equal(errors.length, 0);
  assert(checks.every((x) => x[1]));
  console.log("Verified", checks.length, "public animation checks");
} finally {
  fs.writeFileSync(dir + "/results.json", JSON.stringify({ checks, errors }, null, 2));
  await browser.close();
}
