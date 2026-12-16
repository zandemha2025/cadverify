// Only local files. Fulfill the zoom origin in Chromium without starting an HTTP listener.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { nativeZoom } from "./native-zoom.mjs";
const { chromium } = createRequire(new URL("../../frontend/package.json", import.meta.url))(
  "playwright-core",
);
const [complete, failed, out] = process.argv.slice(2);
assert(complete && failed && out, "Provide a completed report, an incomplete report and a new output path.");
mkdirSync(out, { mode: 0o700 });
const checks = [],
  errors = [];
function rec(label, test) {
  checks.push([label, !!test]);
  assert(test, label);
}
const shot = (page, name) => page.screenshot({ path: out + "/" + name + ".png" });
async function layout(page, mode) {
  const layout = await page.evaluate(() => ({
    width: innerWidth,
    overflow: document.documentElement.scrollWidth - innerWidth,
    clipped: [...document.querySelectorAll("h1,h2,summary,dd,p,li")].filter(
      (el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1,
    ).length,
    script: document.scripts.length,
  }));
  rec(mode + " text and numbers fit", layout.overflow <= 0 && !layout.clipped && !layout.script);
}
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ offline: true });
  page.on("pageerror", (e) => errors.push(e.name));
  page.setDefaultTimeout(5000);
  for (const [file, ok] of [
    [complete, true],
    [failed, false],
  ]) {
    await page.setViewportSize({ width: 1280, height: 810 });
    await page.goto(pathToFileURL(file).href);
    rec(
      "Hold is visible even when checks " + (ok ? "pass" : "fail"),
      await page.getByText("Customer access on hold", { exact: true }).isVisible(),
    );
    rec(
      "Local outcome is clear",
      await page
        .getByRole("heading", { name: ok ? "Local checks completed" : "Incomplete exercise" })
        .isVisible(),
    );
    rec(
      "No unsupported result on an incomplete report",
      (await page.getByText("Measured availability").count()) === Number(ok),
    );
    rec(
      "Only a complete rehearsal claims the interrupted delivery was recovered",
      (await page.getByText(/retried the interrupted audit export/).count()) === Number(ok),
    );
    if (ok) {
      rec(
        "Missing probes never become uptime",
        (await page.getByText("43,199", { exact: true }).isVisible()) &&
          (await page.getByText("Unavailable", { exact: true }).isVisible()),
      );
      rec(
        "Independent reviewers still pending",
        await page.getByText(/founder, buyer security, counsel/).isVisible(),
      );
      await shot(page, "summary");
    } else {
      rec(
        "Recovery failure explains what remains unverified",
        await page.getByText(/Verify the restored service/).isVisible(),
      );
      await shot(page, "failed");
    }
    const items = page.locator("details");
    for (let i = 0; i < (await items.count()); i++) {
      await page.keyboard.press("Tab");
      const item = items.nth(i);
      rec(
        "Focus reaches disclosure " + i,
        await item.locator("summary").evaluate((el) => el.matches(":focus-visible")),
      );
      await page.keyboard.press(i % 2 ? "Space" : "Enter");
      rec("Keyboard opens disclosure " + i, await item.evaluate((el) => el.open));
      if (ok && i < 3) {
        await item.evaluate((el) => el.scrollIntoView({ block: "start" }));
        await shot(page, ["ledger", "notice", "outage"][i]);
      }
    }
    if (ok) {
      rec("Draft expressly remains unsent", await page.getByText(/Unsent exercise draft/).isVisible());
      rec(
        "Resumed export remains pending until delivery is confirmed",
        await page.getByText(/same [1-9]\d* events returned in order.*receipt is still pending/s).isVisible(),
      );
      rec(
        "Operator sees a separate copy refused changed evidence",
        await page.getByText(/Seven changed records stopped verification/).isVisible(),
      );
      rec(
        "Replayed holds distinguish matching targets from temporary reasons",
        (await page.getByText(/Both holds on the older copy.*temporary reasons/s).isVisible()) &&
          (await page.getByText(/tenant data holds.*older copy missing 0, changed 2/).isVisible()),
      );
      for (const name of [
        "tenant data holds",
        "tenant controlled objects",
        "tenant control events",
        "tenant audit deliveries",
      ]) {
        rec(
          "Reconciled " + name,
          await page.getByText(new RegExp(name + ".*current differences 0")).isVisible(),
        );
      }
      const hashes = await page
        .locator("p")
        .filter({ hasText: /Revision [BC] · .* CAD/ })
        .locator("code")
        .allTextContents();
      rec(
        "Original and replacement show distinct CAD digests",
        hashes.length === 2 && new Set(hashes).size === 2 && hashes.every((v) => /^[0-9a-f]{64}$/.test(v)),
      );
      rec(
        "An old copy missed an accepted cost record",
        await page.getByText(/supplier cost evidence.*older copy missing 1/).isVisible(),
      );
      rec(
        "Stopped worker had a closed gate",
        await page.getByText(/stopped · HTTP 503.*blocked/).isVisible(),
      );
    }
    for (const width of [320, 390, 768, 1280, 1440]) {
      await page.setViewportSize({ width, height: 850 });
      await page.locator("html").evaluate((el, w) => (el.dir = w === 320 ? "rtl" : "ltr"), width);
      await layout(page, (ok ? "Completed " : "Failed ") + width);
      if (width === 320) {
        await page.evaluate(() => scrollTo(0, 0));
        await shot(page, ok ? "narrow" : "failed-narrow");
      }
    }
    await page.evaluate(() => {
      document.querySelector("h1").textContent =
        "فحص محلي · 事業所 · " + "Wiederherstellungsvereinbarung".repeat(8);
    });
    await page.setViewportSize({ width: 320, height: 750 });
    await layout(page, "Long multilingual heading");
  }
  const origin = "http://127.0.0.1:50993";
  const profile = await nativeZoom(chromium, origin);
  try {
    const content = readFileSync(complete);
    await profile.page
      .context()
      .route("**/*", (route) =>
        route.request().url() === origin + "/"
          ? route.fulfill({ body: content, contentType: "text/html;charset=utf-8" })
          : route.abort(),
      );
    await profile.page.goto(origin);
    const measured = await profile.zoom(2);
    writeFileSync(out + "/zoom.json", JSON.stringify(measured));
    await layout(profile.page, "Desktop browser zoom 200%");
    const session = await profile.page.context().newCDPSession(profile.page);
    try {
      const { data } = await session.send("Page.captureScreenshot", { format: "png", fromSurface: true });
      const image = Buffer.from(data, "base64");
      rec("Zoom capture covers the physical window", image.readUInt32BE(16) === measured.before.width);
      writeFileSync(out + "/zoom.png", image);
    } finally {
      await session.detach();
    }
  } finally {
    await profile.close();
  }
  rec("No page errors", errors.length === 0);
  console.log("Passed", checks.length, "offline browser checks.");
} finally {
  writeFileSync(out + "/results.json", JSON.stringify({ checks, errors }, null, 2));
  await browser.close();
}
