// Exercise the actual local file without a server. Chromium zoom alone needs a loopback origin.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { nativeZoom } from "./native-zoom.mjs";

const { chromium } = createRequire(new URL("../../frontend/package.json", import.meta.url))("playwright-core");
assert.equal(process.argv.length, 3, "Give a fresh private evidence folder");
const out = resolve(process.argv[2]);
process.umask(0o077);
mkdirSync(out);
const folder = join(out, "تمرين · 価格");
const run = (...args) => execFileSync(process.env.PYTHON || "python3", [
  "-I", "-S", fileURLToPath(new URL("./price_study.py", import.meta.url)), ...args, folder,
], { env: { HOME: out, PATH: process.env.PATH, LANG: "en_US.UTF-8" }, encoding: "utf8" });
run();
const file = join(folder, "simulation.html");
const data = readFileSync(file);
const sha = createHash("sha256").update(data).digest("hex");
const checks = [];
const errors = [];
const check = (name, ok) => {
  checks.push([name, !!ok]);
  assert(ok, name);
};
const browser = await chromium.launch({ headless: true });
const p = await browser.newPage({ viewport: { width: 1340, height: 900 }, offline: true });
const image = (name, fullPage = true) => p.screenshot({ path: join(out, name + ".png"), fullPage });
p.on("pageerror", (error) => errors.push(error.name));
p.on("console", (message) => { if (message.type() === "error") errors.push("console error"); });
p.on("request", (request) => { if (!request.url().startsWith("file:")) errors.push("remote request"); });
p.setDefaultTimeout(4000);
const field = (name) => p.getByRole("combobox", { name });
const button = (name) => p.getByRole("button", { name, exact: true });
const get = (id) => p.locator("#" + id).innerText();
const until = async (id, value) => p.waitForFunction(
  ([key, text]) => document.getElementById(key).textContent === text, [id, value],
);
const amounts = () => p.locator("#offers .amount").allTextContents();
const basis = (value) => field("Show bid amounts").selectOption(value);
const focus = (node) => node.evaluate((el) => el.scrollIntoView({ block: "center" }));
const fit = async (width, dir = "ltr", scale = 1) => {
  await p.setViewportSize({ width, height: 900 });
  const problems = await p.evaluate(({ dir, scale }) => {
    document.documentElement.dir = dir;
    document.documentElement.style.fontSize = scale * 100 + "%";
    const failures = [...document.querySelectorAll("body,main,select,label,button,article,dt,dd,summary,p,li")]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => el.id || el.tagName);
    if (getComputedStyle(document.getElementById("error")).direction !== "ltr") failures.push("error sign");
    return failures;
  }, { dir, scale });
  if (problems.length) console.log("Overflow", problems);
  check("Readable numbers at " + width + " " + dir + " text size " + scale, !problems.length);
};
let native;
try {
  await p.goto(pathToFileURL(file).href);
  await until("coverage", "3 of 4");
  check("The offline file is labeled as a simulation", await p.getByText("Simulation only", { exact: true }).isVisible());
  check("The starting score matches three hand-calculated errors", await get("average") === "16.7%" &&
    await get("tail") === "30.0%" && await get("inside") === "2 of 3" && await get("target") === "$11.00");
  check("There is no route for uploading, saving or promoting bids",
    await p.locator('input:not([type="checkbox"]),form,a,textarea,iframe').count() === 0);
  await image("original");
  await p.keyboard.press("Tab");
  await p.keyboard.type("$8");
  await until("forecast", "$8.00");
  check("A keyboard prediction change leaves the original visible",
    await get("average") === "25.8%" && (await get("original")).includes("16.7%"));
  await p.keyboard.press("Tab");
  await p.keyboard.press("n");
  await until("coverage", "2 of 4");
  check("No replies keep all four planned parts", await get("target") === "No comparable bid" && await get("error") === "Unscored");
  await image("missing");
  await field("Sleeve bids A and B").selectOption("lot");
  await until("error", "-33.3%");
  const savedURL = p.url();
  await p.reload();
  await until("error", "-33.3%");
  check("A bookmark replays the changed forecast and one bid", p.url() === savedURL &&
    await get("target") === "$12.00" && await get("average") === "27.8%");
  await button("Reset exercise").click();
  await until("average", "16.7%");
  await basis("lot");
  await p.getByText("$100.00", { exact: true }).waitFor();
  check("Per-lot display retains one recurring USD score", (await amounts()).slice(0, 2).join() === "$100.00,$120.00" &&
    await get("average") === "16.7%");
  await basis("all");
  await p.getByText("$13.00", { exact: true }).waitFor();
  const charges = p.getByText("Inspect lot charges for A", { exact: true });
  await charges.focus();
  await charges.press("Enter");
  check("The all-in view applies three lot charges once", (await amounts()).slice(0, 2).join() === "$13.00,$12.00" &&
    (await get("offers")).includes("($100.00 + $30.00) ÷ 10 = $13.00") && await get("target") === "$11.00");
  await focus(charges);
  await image("lot-charges", false);
  const excluded = p.getByRole("checkbox", { name: "Only excluded bids" });
  await excluded.check();
  await p.locator("#offers .usable").first().waitFor({ state: "detached" });
  const held = await get("offers");
  check("Only exclusions shows currency, quantity and setup differences", (await amounts()).length === 3 &&
    ["exchange rate", "100 units", "no breakdown"].every((reason) => held.includes(reason)));
  await focus(p.locator("#offers"));
  await image("excluded", false);
  await button("Inspect Cap").click();
  await p.getByText("No excluded bids for this part.").waitFor();
  check("The empty filtered result has an explanation", await get("target") === "$10.00");
  await excluded.uncheck();
  await p.getByText("$15.00", { exact: true }).waitFor();
  check("Tooling adds five dollars per unit without changing the median", await get("target") === "$10.00");
  await button("Inspect Clip").click();
  await p.getByText("Unknown", { exact: true }).waitFor();
  check("An unknown inspection charge leaves the all-in amount blank", await get("target") === "$5.00" &&
    (await get("offers")).includes("Missing inspection"));
  await basis("lot");
  await p.getByText("$250.00", { exact: true }).waitFor();
  check("A per-hundred quote scales to a 50-unit lot", (await get("offers")).includes("$500.00 ÷ 100 × 50 = $250.00"));
  await button("Inspect Guide").click();
  await until("target", "No comparable bid");
  check("No reply and a declined bid are distinct", (await get("offers")).includes("No reply") &&
    (await get("offers")).includes("Declined to quote"));
  await button("Reset exercise").click();
  await until("target", "$11.00");
  await p.getByText(/What if one bid group/).click();
  check("Omitting group A removes a scored part", (await get("omissions")).includes("Without A · 2 of 4"));
  await p.getByText("How are the errors calculated?").click();
  await fit(320, "rtl");
  await p.evaluate(() => window.scrollTo(0, 0));
  await image("narrow-rtl");
  const expected = {
    frozen: ["16.7%", "20.0%", "19.4%", "25.0%"],
    low: ["25.8%", "23.3%", "27.8%", "25.0%"],
    high: ["25.8%", "30.0%", "22.2%", "25.0%"],
    skip: ["25.0%", "25.0%", "25.0%", "25.0%"],
  };
  for (const [choice, values] of Object.entries(expected)) {
    await field("Sleeve prediction").selectOption(choice);
    for (const [index, available] of ["both", "each", "lot", "neither"].entries()) {
      await field("Sleeve bids A and B").selectOption(available);
      await until("average", values[index]);
      const unscored = choice === "skip" || available === "neither";
      check("Narrow layout " + choice + " / " + available + " score and count",
        await get("coverage") === (unscored ? "2 of 4" : "3 of 4") &&
        (await get("error") === "Unscored") === unscored);
    }
  }
  await button("Reset exercise").click();
  await until("average", "16.7%");
  await fit(390);
  await fit(640, "ltr", 2);
  await fit(1440);
  await p.goto(pathToFileURL(file).href + "#unknown/" + "大阪الرياض".repeat(64));
  await p.getByRole("alert").waitFor();
  check("An unknown bookmark warns and shows the original", await get("average") === "16.7%");
  await button("Reset exercise").click();
  await p.getByRole("alert").waitFor({ state: "hidden" });
  check("The file never contacts another origin", !errors.length);
  check("Replay compares every byte in the saved exercise", run("--verify").includes(sha));

  // Use the exact generated bytes for Chrome's tab-zoom API. No listener or external request.
  const origin = "http://127.0.0.1:34576";
  native = await nativeZoom(chromium, origin);
  const page = native.page;
  await page.route("**/*", (route) => route.request().url() === origin + "/"
    ? route.fulfill({ body: data, contentType: "text/html" }) : route.abort());
  await page.goto(origin);
  const zoom = await native.zoom(2);
  await page.getByText("3 of 4", { exact: true }).waitFor();
  await focus(page.locator(".metrics"));
  check("The simulation fits native 200% zoom", zoom.after.width <= 640 &&
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const camera = await page.context().newCDPSession(page);
  const frame = await camera.send("Page.captureScreenshot", { fromSurface: true, captureBeyondViewport: false });
  writeFileSync(join(out, "zoom.png"), Buffer.from(frame.data, "base64"));
  await camera.detach();
  console.log("Passed", checks.length, "offline study checks");
} catch (error) {
  errors.push(error.name);
  await image("failure");
  throw error;
} finally {
  writeFileSync(join(out, "results.json"), JSON.stringify({ sha, checks, errors }, null, 2));
  await native?.close();
  await browser.close();
}
