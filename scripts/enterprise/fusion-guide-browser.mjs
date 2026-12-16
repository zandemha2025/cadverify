// Follow the API reference link. The experiment has no public installer.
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
const checks = [],
  errors = [];
function check(name, pass) {
  checks.push([name, pass]);
  assert(pass, name);
}
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    baseURL: base,
    viewport: { width: 1280, height: 820 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(9000);
  page.on("pageerror", (error) => errors.push(error.name));
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === base ? route.continue() : route.abort(),
  );
  await page.goto("/api-reference#fusion");
  const section = page.locator("#fusion");
  const guide = section.getByRole("link", { name: "Read the experiment guide", exact: true });
  await guide.waitFor();
  check("The reference limits Fusion to a local experiment", /local experiment/i.test(await section.innerText())
    && await section.locator("a[download],a[href*=releases]").count() === 0);
  await guide.focus();
  check("The API guide link stays on the test site", (await guide.getAttribute("href")) === "/api-reference/fusion");
  await page.keyboard.press("Enter");
  await page.waitForURL(base + "/api-reference/fusion");
  await page.getByRole("heading", { name: "Check a saved Fusion revision", level: 1 }).waitFor();
  const robots = page.locator('meta[name="robots"]');
  await robots.waitFor({ state: "attached" });
  check("The local experiment asks search engines to leave it out of results",
    /\bnoindex\b/i.test(await robots.getAttribute("content")));
  const body = await page.locator("article").innerText();
  check(
    "The first screen explains why native host support remains unverified",
    body.includes("native installation") && body.includes("no public installer"),
  );
  check(
    "The operator can distinguish a canceled preview from retained bytes",
    body.includes("Cancel") && body.includes("retains the STEP file"),
  );
  check(
    "An exact repeat and a changed file have distinct outcomes",
    body.includes("same receipt") && body.includes("revision conflict"),
  );
  check(
    "No download or credentials are requested",
    (await page.locator("article input,article a[download],article a[href*=releases]").count()) === 0,
  );
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1280, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 810 });
    const pageFit = await page.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth &&
        [...document.querySelectorAll("article h1,article h2,article p,article li")].every(
          (e) => e.scrollWidth <= e.clientWidth + 1,
        ),
    );
    check(width + "px overview and headings fit", pageFit);
    await page.screenshot({ path: dir + "/guide-" + width + ".png" });
  }
  await page
    .getByRole("navigation", { name: "On this page" })
    .getByRole("link", { name: "Verify the receipt" })
    .click();
  await page.waitForURL(base + "/api-reference/fusion#receipt");
  await page.screenshot({ path: dir + "/receipt.png" });
  await page.locator("#receipt").getByRole("link", { name: "Return to the API guide" }).click();
  await page.waitForURL(base + "/api-reference#fusion");
  await guide.waitFor();
  check("Return link opens the Fusion section", await guide.isVisible());
  check("No page errors", errors.length === 0);
  console.log("Verified", checks.length, "Fusion guide checks");
} finally {
  fs.writeFileSync(dir + "/results.json", JSON.stringify({ checks, errors }, null, 2));
  await browser.close();
}
