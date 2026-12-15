// Exercise the real site, session, checker and saved record on the disposable CI app.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { storedZip } from "../src/components/v4/many/catalog-zip.ts";
import { BoxGeometry, Mesh } from "three";
import { STLExporter } from "three/addons/exporters/STLExporter.js";
import { checkPublicPage, checkNoFileControls, checkPasswordSignup, watchPublicFiles } from "../../scripts/e2e/public-site-journey.mjs";
import { checkWorkerAnswer, checkWorkerReturn } from "./first-worker.mjs";
import { checkMachineChange } from "./machine-compare.mjs";
import { checkCatalogPricing } from "./catalog-pricing.mjs";
import { checkInvoicePreview } from "./invoice-preview.mjs";
import { checkRecordedOrder } from "../../scripts/e2e/cost-governance-draft-validation.mjs";
import { checkDirectReturn } from "./direct-return.mjs";
import { checkFinishedPrice, expectedUnit, finishedEstimate, readSavedDecision } from "./first-cost.mjs";
import { assertAccount, expectStatus } from "./workspace-privacy.mjs";

const base = "http://localhost:3000";
const out = new URL("../../.gstack/qa-reports/website-redesign/conversion/", import.meta.url);
const signup = "/api/auth/signup";
const validate = "/api/proxy/validate";
const cost = validate + "/cost";
const commit = process.env.GITHUB_SHA;
assert.equal(new URL(process.env.DATABASE_URL).hostname, "localhost", "Requires a disposable database");
assert.equal(process.env.GITHUB_ACTIONS, "true");
assert.match(commit, /^[0-9a-f]{40}$/);
assert.equal(process.env.NEXT_PUBLIC_UI_V4, "1");
await mkdir(out, { recursive: true });

const browser = await chromium.launch({
  channel: "chrome",
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--enable-unsafe-swiftshader"],
});
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
const page = await context.newPage();
const journey = { commit, checks: [], passed: false };
const posts = [];
const errors = [];
const pathOf = request => new URL(request.url()).pathname;
page.setDefaultTimeout(20_000);
page.on("pageerror", error => { errors.push(error.name); });
page.on("request", request => {
  if (request.method() === "POST") posts.push(pathOf(request));
  const url = new URL(request.url());
  if (/(^|\.)(posthog\.com|rb2b\.com|reb2b\.com|ddwl4m2hdecbv\.cloudfront\.net)$/.test(url.hostname)) {
    errors.push("Unconsented analytics");
  }
});
page.on("response", response => {
  if (response.status() >= 500 && !(response.status() === 503 && [signup, "/api/auth/me/usage"].includes(pathOf(response)) && response.headers()["x-journey-test"] === "retry")) errors.push("HTTP " + response.status());
});

function step(name) {
  journey.current = name;
  console.log("Checking " + name);
}

function verified(evidence = {}) {
  journey.checks.push({ name: journey.current, ...evidence });
}

async function frame(name, source = page) {
  await source.evaluate(() => document.fonts.ready);
  // Only capture an empty form or synthetic geometry. Never persist typed credentials.
  assert.equal(await source.locator('input[type="password"],input[type="email"]').evaluateAll(
    inputs => inputs.some(input => input.value.length > 0)), false);
  await source.screenshot({ path: new URL(name + ".png", out).pathname, animations: "disabled" });
}

async function fits() {
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "Page overflows");
}

const banner = page.getByRole("banner");
const main = page.getByRole("main");
const entry = (signedIn = false) => main.getByRole("link", {
  name: signedIn ? "Open ScaleCAD" : "Create account", exact: true,
}).first();
const selectButton = page.getByTestId("home-drop").locator('input[type="file"]');
const verifyPhone = page.getByRole("link", { name: "Verify phone", exact: true }).first();
const account = page.getByRole("button", { name: "Create account", exact: true });
const workspaceAudience = "Everyone in your workspace can see standard saved parts and costs. Controlled parts may need extra permission.";
const publicAudience = "A work email alone doesn’t give coworkers access. " + workspaceAudience;

async function home(signedIn = false) {
  const response = await page.goto(base + "/", { waitUntil: "networkidle" });
  assert.equal(response.status(), 200);
  assert.equal(response.headers()["x-proofshape-build"], commit);
  await checkPublicPage(page, "/", signedIn ? "signed-in" : "signup");
  await fits();
  const bounds = await entry(signedIn).evaluate(element => {
    const { x, y, width, height, bottom } = element.getBoundingClientRect();
    return { visible: y >= 0 && height >= 44 && bottom <= innerHeight &&
        element.contains(document.elementFromPoint(x + width / 2, y + height / 2)),
      buttonBottom: Math.ceil(bottom), viewportHeight: innerHeight };
  });
  assert(bounds.visible, "Account entry is covered or below the first screen");
  return bounds;
}

async function center(element) {
  await element.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await element.locator("img").evaluateAll(images => Promise.all(images.map(image => image.decode())));
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await fits();
}

async function tour(width) {
  step("Rotate, inspect, watch and dismiss the product demo at " + width);
  const viewer = page.getByRole("slider", { name: "Rotate the bearing housing" });
  await center(viewer);
  const button = name => main.getByRole("button", { name, exact: true });
  const before = await viewer.screenshot();
  await button("Rotate right").tap();
  await page.waitForFunction(() => document.querySelector('[role=slider] span')?.style.backgroundPosition);
  assert.equal(await viewer.getAttribute("aria-valuenow"), "10");
  await viewer.press("End");
  assert.equal(await viewer.getAttribute("aria-valuenow"), "350");
  await viewer.press("Home");
  const drag = async (dx, dy) => {
    const { x, y, width: w, height: h } = await viewer.boundingBox();
    await page.mouse.move(x + w * 0.5, y + h * 0.5);
    await page.mouse.down();
    await page.mouse.move(x + w * (0.5 + dx), y + h * (0.5 + dy), { steps: 5 });
    await page.mouse.up();
  };
  await drag(0.26, 0);
  assert.notEqual(await viewer.getAttribute("aria-valuenow"), "0");
  assert(!(await viewer.screenshot()).equals(before), "Dragging did not change the model");
  await frame("spin-" + width);
  await button("X-ray").tap();
  assert.equal(await button("X-ray").getAttribute("aria-pressed"), "true");
  await viewer.tap();
  assert.equal(await button("X-ray").getAttribute("aria-pressed"), "true", "A tap closed X-ray");
  await drag(0, 0.24);
  await drag(0.03, 0.24);
  assert.equal(await button("X-ray").getAttribute("aria-pressed"), "true", "A vertical drag closed X-ray");
  await viewer.locator('img[src="/tour/inside.webp"]').evaluate(image => image.decode());
  await frame("inside-" + width);
  await drag(0.26, 0);
  assert.equal(await button("X-ray").getAttribute("aria-pressed"), "false", "Rotation should leave X-ray");
  await button("X-ray").tap();
  assert.equal(await button("X-ray").getAttribute("aria-pressed"), "true");
  await button("Rotate left").tap();
  assert.equal(await button("X-ray").getAttribute("aria-pressed"), "false");

  const demo = main.getByRole("link", { name: "Watch demo" });
  const dialog = page.getByRole("dialog", { name: "Inside ScaleCAD" });
  const player = dialog.locator("video");
  assert(await page.evaluate(() => [...document.querySelectorAll("video")].every(v => v.paused && !v.currentTime)));
  await demo.focus();
  await page.keyboard.press("Enter");
  await dialog.waitFor();
  await page.waitForFunction(() => document.querySelector("dialog[open] video")?.currentTime > .25);
  assert(await player.evaluate(video => video.duration > 25 && video.videoWidth === 1440 && video.muted));
  await player.evaluate(video => video.pause());
  const cueAt = async (at, snippet) => {
    await player.evaluate((el, seconds) => { el.currentTime = seconds; }, at);
    await page.waitForFunction(({ at, snippet }) => {
      const video = document.querySelector("dialog[open] video");
      const text = video?.textTracks[0]?.activeCues?.[0]?.text;
      return video && !video.seeking && Math.abs(video.currentTime - at) < 0.1 && text?.includes(snippet);
    }, { at, snippet });
    if (width === 320) {
      const caption = dialog.locator("p").filter({ hasText: snippet });
      await caption.waitFor();
      assert(await caption.evaluate(el => {
        const rect = el.getBoundingClientRect();
        const player = el.parentElement.querySelector("video").getBoundingClientRect();
        return rect.top >= player.bottom - 1 && rect.bottom <= innerHeight && el.scrollWidth <= el.clientWidth;
      }));
    }
  };
  await cueAt(2, "bearing housing");
  await frame("movie-" + width);
  await cueAt(8, "2°");
  await cueAt(12, "113 machine hours");
  await cueAt(16, "$14.37");
  await cueAt(19, "$13.49");
  await cueAt(19, "Estimated labor falls to $3.79");
  await cueAt(23, "$3.66");
  await cueAt(23, "from PLA to polypropylene");
  await frame("movie-redesign-" + width);
  await cueAt(28, "$15.89");
  await frame("movie-make-buy-" + width);
  assert(await unobstructed(dialog.getByRole("button", { name: "Close demo" })));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.querySelector("video")?.paused);
  assert(await demo.evaluate(el => document.activeElement === el));
  await demo.tap();
  await dialog.getByRole("link", { name: "Explore the steps" }).tap();
  await page.waitForURL(url => url.hash === "#how-it-works");
  await dialog.waitFor({ state: "hidden" });
  verified({ controls: ["touch", "keyboard", "drag", "xray", "play", "captions", "escape", "explore"], cues: 7 });

  step("Review design, machine hours, costs and sourcing before signup at " + width);
  const design = main.locator("#design");
  await center(design);
  await design.getByRole("button", { name: "Part", exact: true }).tap();
  await design.locator('img[src="/tour/part.webp"]').evaluate(image => image.decode());
  assert.match(await design.innerText(), /single, closed part/);
  await design.getByRole("button", { name: "Show issue" }).tap();
  await design.locator('img[src="/tour/finding.webp"]').evaluate(image => image.decode());
  assert.match(await design.innerText(), /2°/);
  await center(design.locator("figure"));
  await frame("design-" + width);
  const machine = main.locator("#machine");
  await center(machine.locator("figure"));
  const time = machine.getByRole("group", { name: "Available printer hours" });
  const hour = value => time.getByRole("button", { name: value + " h", exact: true });
  const verdict = machine.locator("figcaption");
  const headline = verdict.locator("strong");
  assert.match(await machine.innerText(), /256 mm cube/);
  assert.match(await verdict.innerText(), /95 × 85 × 28 mm/);
  assert.match(await verdict.innerText(), /100 parts take an estimated 113 machine hours/);
  assert.match(await headline.innerText(), /part fits.*33 hours short/is);
  assert.equal(await hour(80).getAttribute("aria-pressed"), "true");
  assert(await unobstructed(hour(120)));
  await frame("fit-" + width);
  await hour(120).tap();
  assert.equal(await hour(120).getAttribute("aria-pressed"), "true");
  assert.match(await headline.innerText(), /part fits.*7 hours left/is);
  await frame("capacity-" + width);
  await hour(80).press("Enter");
  assert.match(await headline.innerText(), /part fits.*33 hours short/is);
  await fits();
  const volume = main.locator("#quantity");
  await center(volume.locator("figure"));
  const comparison = main.locator("#decision");
  assert.match(await comparison.innerText(), /compare [^.]*supplier quote.*separate from what you pay today/i);
  const confirmComparison = async (n, cost, outside, difference) => {
    const selected = comparison.getByRole("button", { name: n.toLocaleString("en-US"), exact: true });
    assert.equal(await selected.getAttribute("aria-pressed"), "true");
    assert.equal(await comparison.locator('button[aria-pressed="true"]').count(), 1);
    const quotes = comparison.locator("dl > div");
    assert((await quotes.nth(0).innerText()).includes(cost));
    assert((await quotes.nth(1).innerText()).includes(outside));
    const note = await comparison.locator("figcaption").innerText();
    assert(note.includes(difference + " per part"));
    assert(note.includes("typical rates"));
  };
  for (const [n, cost, outside, difference, labor, range] of [
    [100, "$14.37", "$15.89", "$1.52", "$4.67", "$11.77 to $16.97"],
    [1000, "$13.49", "$15.10", "$1.61", "$3.79", "$10.96 to $16.03"],
    [10000, "$12.42", "$14.14", "$1.72", "$2.72", "$9.94 to $14.91"],
  ]) {
    const amount = volume.getByRole("button", { name: n.toLocaleString("en-US"), exact: true });
    await amount.tap();
    assert.equal(await amount.getAttribute("aria-pressed"), "true");
    assert.equal(await volume.locator('button[aria-pressed="true"]').count(), 1);
    const price = amount.getByText(cost, { exact: true });
    assert(await price.isVisible());
    const bar = await amount.evaluate(row => {
      const label = document.getElementById(row.getAttribute("aria-labelledby"));
      const value = document.getElementById(row.getAttribute("aria-describedby"));
      const sized = row.querySelector('span[aria-hidden="true"] > span');
      const visible = el => parseFloat(getComputedStyle(el).fontSize) >= 15 &&
        el.scrollWidth <= el.clientWidth + 1;
      return {
        readable: visible(label) && visible(value) && label.getBoundingClientRect().right < value.getBoundingClientRect().left,
        height: row.getBoundingClientRect().height,
        width: sized.getBoundingClientRect().width,
        full: sized.parentElement.getBoundingClientRect().width,
        labor: sized.firstElementChild.getBoundingClientRect().width,
      };
    });
    assert(bar.readable && bar.height >= 44 && bar.full >= 50, "Order and price must stay readable");
    assert(Math.abs(bar.width - bar.full * Number(cost.slice(1)) / 14.37) < 1);
    assert(Math.abs(bar.labor - bar.full * Number(labor.slice(1)) / 14.37) < 1);
    const label = await volume.locator("figcaption").innerText();
    assert(label.includes(cost + " each"), "Incorrect price for " + n);
    assert.equal(label.includes("$3.66"), n === 10000);
    await confirmComparison(n, cost, outside, difference);
    assert((await comparison.locator("figcaption").innerText()).includes(range));
    const details = volume.locator("details");
    const expand = details.locator("summary");
    assert.equal(await expand.innerText(), "Printing costs · " + cost + " each");
    await expand.press("Enter");
    await details.locator("dl").waitFor();
    assert.deepEqual(await details.locator("dd").allInnerTexts(), ["$5.88", "$2.92", "$0.90", labor]);
    const printing = await details.locator("p").innerText();
    assert(printing.includes("printing cost for " + n.toLocaleString("en-US") + " parts is " + range + " each"));
    await center(details);
    await frame("unit-cost-" + n + "-" + width);
    await expand.tap();
    assert(!await details.locator("dl").isVisible());
    await center(volume.locator("figure"));
    if (n !== 100) {
      const announcement = await main.locator('#how-it-works [role="status"]').textContent();
      assert(announcement.includes(cost + " each in-house, " + outside + " each outside"));
      assert.equal(announcement.includes("requires a redesign"), n === 10000);
    }
    if (n === 10000) {
      assert.match(label, /requires a redesign and a switch from PLA to polypropylene/);
      await frame("redesign-" + width);
    }
    await fits();
  }
  await center(comparison.locator("figure"));
  await frame("make-buy-volume-" + width);
  const small = comparison.getByRole("button", { name: "100", exact: true });
  await small.focus();
  await small.press("Enter");
  await confirmComparison(100, "$14.37", "$15.89", "$1.52");
  assert.equal(await volume.getByRole("button", { name: "100", exact: true }).getAttribute("aria-pressed"), "true");
  assert(await volume.getByRole("button", { name: "100", exact: true }).getByText("$14.37", { exact: true }).isVisible());
  assert((await volume.locator("figcaption").innerText()).includes("$14.37 each"));
  await fits();
  await frame("make-buy-" + width);
  const faq = main.locator('section[aria-labelledby="questions"] details');
  assert.equal(await faq.count(), 7);
  const sizeAnswer = faq.filter({ hasText: "How large can my file be?" });
  for (const item of await faq.all()) {
    await item.locator("summary").tap();
    await item.locator("p").waitFor();
    await fits();
  }
  assert.match(await sizeAnswer.innerText(), /2 GB.*lower limit.*before sending it.*unpacked first/s);
  const usage = faq.filter({ hasText: "What counts as a free check?" });
  assert.match(await usage.innerText(), /Free checks don’t reset.*new file uses 1 check.*same name and contents uses none/s);
  await center(usage);
  await frame("free-checks-" + width);
  const audience = main.getByText(publicAudience);
  await center(audience);
  assert(await unobstructed(audience));
  assert.match(await main.innerText(), /Members can delete.*only if no one else.*Viewers can’t delete/);
  await frame("trust-" + width);
  await center(main.locator("#questions").locator(".."));
  await frame("answers-" + width);
  await checkNoFileControls(page);
  assert.deepEqual(posts.filter(p => [signup, validate, cost].includes(p)), []);
  verified({ availableHours: [80, 120], estimatedHours: 113, compared: [100, 1000, 10000], costBreakdowns: 3, bidirectionalOrder: true, disclosedRedesign: true, mandatoryRegistration: false });

  step("Understand shared storage without choosing a file at " + width);
  const files = main.getByRole("link", { name: "How your files are handled" });
  await files.tap();
  await page.waitForURL(base + "/security");
  const explanation = main.getByText(/ScaleCAD processes your design on its servers/).first();
  await explanation.waitFor();
  assert((await explanation.innerText()).includes(publicAudience));
  assert.match(await main.innerText(), /your own workspace.*invitation.*company sign-in.*active workspace/s);
  await checkNoFileControls(page);
  await page.waitForFunction(() => scrollY === 0);
  assert(await explanation.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight),
    "File-handling answer is below the first screen");
  await frame("storage-" + width);
  const hosting = main.locator("#hosting");
  await hosting.getByText(/^Saved files · /).waitFor();
  await hosting.getByText(/^Temporary uploads · /).waitFor();
  await center(hosting.getByText(/^Temporary uploads · /));
  await fits();
  await frame("storage-locations-" + width);
  verified({ submittedFiles: 0, configurationRows: 2, workspaceExplained: true });

  step("Start from the sourcing comparison without losing the account action at " + width);
  await home();
  await center(comparison.locator("figure"));
  const join = banner.getByRole("link", { name: "Get started", exact: true });
  assert(await unobstructed(join), "Account action is hidden at the bottom of the tour");
  await join.tap();
  await page.waitForURL(base + "/signup");
  await checkPasswordSignup(page);
  verified({ actionsToForm: 1 });
}

async function explore() {
  const stories = new Map([
    ["/teams/design-engineering", ["design", "How to review a design"]],
    ["/teams/in-house-manufacturing", ["machine", "How to check machine fit"]],
    ["/teams/cost-engineering", ["quantity", "What goes into the estimate"]],
    ["/teams/sourcing", ["decision", "How to compare a quote"]],
  ]);
  for (const [route, proof] of [
    ["/platform", "img"], ["/method", "figure"],
    ["/teams", "figure"], ["/teams/design-engineering", "figure"], ["/teams/in-house-manufacturing", "figure"],
    ["/teams/cost-engineering", "figure"], ["/teams/shop-owners", "figure"], ["/teams/sourcing", "figure"],
    ["/security", "#contact"], ["/pilot", "#pilot"],
  ]) {
    step("Look up " + route + " before signup");
    const story = stories.get(route);
    if (story) {
      await home();
      const [id, title] = story;
      const guide = main.locator("#" + id).getByRole("link", { name: title, exact: true });
      const preview = main.locator("#" + id + " figure");
      const changed = { design: "Part", machine: "120 h", quantity: "10,000", decision: "1,000" }[id];
      await preview.getByRole("button", { name: changed, exact: true }).tap();
      await center(guide);
      assert.equal(await guide.getAttribute("href"), route);
      await guide.tap();
      await page.waitForURL(base + route);
      const selected = main.locator("header figure").getByRole("button", { name: changed, exact: true });
      await selected.waitFor();
      assert.equal(await selected.getAttribute("aria-pressed"), "true", route);
      const figure = main.locator("header figure");
      const fact = { design: "single, closed part", machine: "7 hours left", quantity: "$12.42 each", decision: "$15.10" }[id];
      assert((await figure.innerText()).includes(fact));
      await center(figure);
      await frame("guide-" + id);
      await checkNoFileControls(page);
      assert.equal(await entry().getAttribute("href"), "/signup", route);
    }
    const response = story ? await page.reload({ waitUntil: "networkidle" })
      : await page.goto(base + route, { waitUntil: "networkidle" });
    assert.equal(response.status(), 200);
    await checkPublicPage(page, route);
    if (story) {
      const first = { design: "Show issue", machine: "80 h", quantity: "100", decision: "100" }[story[0]];
      const selected = main.locator("header figure").getByRole("button", { name: first, exact: true });
      assert.equal(await selected.getAttribute("aria-pressed"), "true", "Fresh visit " + route);
    }
    await main.locator(proof).first().waitFor({ state: "attached" });
    const label = route.split("/").pop();
    for (const [width, height] of [[320, 568], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      if (proof === "figure") await center(main.locator(proof).first());
      await fits();
      await frame("visit-" + label + "-" + width);
    }
    if (story) {
      const join = entry();
      await center(join);
      assert(await unobstructed(join), "Account action is covered on " + route);
      await frame("guide-account-" + story[0]);
      await join.tap();
      await page.waitForURL(base + "/signup");
      await checkPasswordSignup(page);
      await frame("guide-signup-" + story[0]);
    }
    verified(story ? { fromStory: story[0], selectionCarried: true } : {});
  }
}

async function select(file, button = selectButton) {
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), button.tap()]);
  await picker.setFiles(file);
}

function watchFileTransfers() {
  const transfers = [];
  const recordTransfer = request => {
    const url = new URL(request.url());
    if (url.searchParams.has("mesh_hash") || url.pathname.includes("/uploads/multipart") ||
      url.pathname.startsWith("/api/proxy/validate") || request.method() === "PUT" ||
      /multipart\/form-data/i.test(request.headers()["content-type"] ?? "")) transfers.push(request.method());
  };
  page.on("request", recordTransfer);
  return { transfers, recordTransfer };
}

async function checkArchiveChoice(usage) {
  const zip = await storedZip(["housing.stl", "工場/spacer.stl"].map((name, i) => ({
    name, data: new Blob([makePart(name, 20 + i).buffer]),
  })));
  const file = { name: "two-parts.zip", mimeType: "application/zip", buffer: Buffer.from(await zip.arrayBuffer()) };
  const drop = page.getByTestId("home-drop");
  const review = drop.getByRole("button", { name: "Review batch", exact: true });
  for (const eligible of [false, true]) {
    step(eligible ? "A two-part ZIP reaches batch review with the actual allowance" :
      "A personal account can choose one part without entering a gated batch");
    const width = eligible ? 1440 : 320;
    await page.setViewportSize({ width, height: eligible ? 900 : 568 });
    const catalog = { eligible, unlimited: false, phone_verification_required: false, cap: eligible ? 7 : 0, remaining: eligible ? 7 : 0, used: 0, reserved: 0 };
    await page.route(usage, async route => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.fulfill({ response, json: { ...await response.json(), plan: "free", catalog } });
    });
    await page.goto(base + "/app", { waitUntil: "networkidle" });
    await selectButton.waitFor();
    const { transfers, recordTransfer } = watchFileTransfers();
    try {
      const before = posts.length;
      await select(file);
      const hint = drop.getByRole("status").filter({ hasText: "2 CAD files" });
      await hint.waitFor();
      await center(hint);
      await fits();
      if (eligible) {
        await review.waitFor();
        assert.match(await drop.innerText(), /7 free/);
        await frame("archive-1440");
        await review.click();
        await page.waitForURL(url => url.pathname === "/app/many" && url.searchParams.get("new") === "1");
        await page.getByText(file.name, { exact: true }).first().waitFor();
        await page.getByText("7 free catalog parts", { exact: true }).first().waitFor();
        await frame("archive-review-1440");
      } else {
        assert.match(await hint.innerText(), /choose one part/i);
        assert.equal(await review.count(), 0);
        assert.equal(await drop.getByRole("link", { name: "Check a batch of parts" }).count(), 0);
        await frame("archive-320");
        await select({ name: "empty.stl", mimeType: "model/stl", buffer: Buffer.alloc(0) });
        await drop.getByRole("alert").filter({ hasText: "empty" }).waitFor();
        assert.equal(await hint.count(), 0);
      }
      assert.equal(posts.slice(before).filter(p => p.startsWith("/api/proxy/")).length, 0);
      assert.deepEqual(transfers, []);
      verified({ width, simulatedAllowance: catalog.cap, cadEntries: 2, reviewed: eligible, fileRequests: 0 });
    } finally {
      page.off("request", recordTransfer);
      await page.unroute(usage);
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

async function provePhoneHandoff(userId) {
  step("Only this account can resume a phone check, with or without a saved number");
  const key = "scalecad.signup-phone";
  const endpoint = "/api/proxy/account/phone";
  const own = "+16165550199";
  const prior = "+16165550142";
  const header = "x-scalecad-account-id";
  const number = page.locator('#mo-phone-number[aria-busy="false"]');
  const resume = page.getByRole("button", { name: "I already have a code", exact: true });
  const code = page.getByRole("heading", { name: "Enter code", exact: true });
  const stored = () => page.evaluate(k => sessionStorage.getItem(k), key);
  async function reloadWith(record, expectedPhone) {
    await page.evaluate(({ key, record }) => {
      const at = Date.now();
      sessionStorage.setItem(key, JSON.stringify({ sentAt: at, at, error: null, ...record }));
    }, { key, record });
    const [lookup] = await Promise.all([
      page.waitForResponse(res => res.request().method() === "GET" && pathOf(res) === endpoint),
      page.reload({ waitUntil: "domcontentloaded" }),
    ]);
    assert.equal(lookup.status(), 200);
    assert.equal(lookup.request().headers()[header], String(userId));
    assert.equal((await lookup.json()).phone, expectedPhone);
    await number.or(code).waitFor();
    assert.equal(await page.getByText(prior, { exact: false }).count(), 0);
  }
  // This new account really has no phone. Even a fresh send marker needs a number on file.
  for (const record of [{ phone: prior }, { userId }]) {
    await reloadWith(record, null);
    assert.equal(await number.inputValue(), "");
    assert(await resume.isDisabled());
    assert.equal(await code.count(), 0);
    if (record.phone) assert.equal(await stored(), null);
  }
  // Simulate only the account lookup. No text or verification may be sent.
  await page.route("**" + endpoint, route => route.fulfill({ json: { phone: own, verified: false } }));
  await reloadWith({ userId: userId + 1 }, own);
  assert.equal(await number.inputValue(), own);
  assert.equal(await code.count(), 0);
  assert.equal(await stored(), null);
  await reloadWith({ userId }, own);
  await code.waitFor();
  await page.getByText("Code for " + own, { exact: true }).waitFor();
  assert.equal(JSON.parse(await stored()).phone, undefined);
  await fits();
  await frame("phone-matched");
  await page.getByRole("button", { name: "Change number", exact: true }).tap();
  assert.equal(await number.inputValue(), own);
  assert.equal(await stored(), null);
  await resume.tap();
  await code.waitFor();
  assert.deepEqual(posts.filter(path => path.startsWith(endpoint)), []);
  verified({ simulated: "signup send markers and a number on file", missingNumber: true, messagesSent: 0 });

  step("Switching accounts stops the phone check before it can continue in a different workspace");
  const mismatch = await context.request.get(base + endpoint, { headers: { [header]: String(userId + 1) } });
  assert.equal(mismatch.status(), 409);
  const problem = await mismatch.json();
  assert.equal((problem.detail ?? problem).code, "workspace_changed");
  const reload = page.getByRole("button", { name: "Reload workspace", exact: true });
  async function conflict(suffix, action) {
    const path = endpoint + suffix;
    const body = { code: "workspace_changed" };
    await page.route("**" + path, route => route.fulfill({
      status: 409, json: suffix === "/start" ? { detail: body } : body,
    }), { times: 1 });
    const [refusal] = await Promise.all([page.waitForResponse(res => pathOf(res) === path), action()]);
    assert.equal(refusal.status(), 409);
    assert.equal(refusal.request().method(), suffix ? "POST" : "GET");
    assert.equal(refusal.request().headers()[header], String(userId));
    await page.getByRole("alert").filter({ hasText: "The signed-in account changed" }).waitFor();
    await reload.waitFor();
    assert.equal(await page.locator("#mo-phone-number, #mo-phone-code").count(), 0);
    assert.equal(await page.getByText(own, { exact: false }).count(), 0);
    assert.equal(await stored(), null);
    await fits();
  }
  // All writes are intercepted here. The outer guard blocks any unexpected sends.
  await conflict("/check", () => page.locator("#mo-phone-code").fill("000000"));
  await reload.tap();
  await number.waitFor();
  assert.equal(await number.inputValue(), own);
  await conflict("/start", () => page.getByRole("button", { name: "Send code", exact: true }).tap());
  await page.unroute("**" + endpoint);
  await conflict("", () => reload.tap());
  await frame("phone-account-changed");
  assert.deepEqual(posts.filter(path => path.startsWith(endpoint)), [endpoint + "/check", endpoint + "/start"]);
  verified({ wrongAccountLookup: 409, simulated: "lookup, code and send conflicts", messagesSent: 0 });
}

// Background requests can outlive the access decision. Each caller checks its visible effect.
async function openAccessPage(route, policy) {
  await Promise.all([
    expectStatus(page.waitForResponse(policy)),
    expectStatus(page.goto(base + route, { waitUntil: "domcontentloaded" })),
  ]);
}

async function proveWorkspaceHold(mode) {
  const textUnavailable = mode === "phone-unavailable";
  step(textUnavailable ? "A phone rule cannot ask for a number when texts are unavailable" :
    "A controlled workspace keeps standard part pickers closed");
  const path = textUnavailable ? "**/api/auth/me/usage" : "**/api/proxy/orgs";
  const routes = textUnavailable ? ["/app/phone", "/app"] : ["/app/check", "/app/many", "/app"];
  const start = posts.length;
  const before = page.viewportSize();
  await page.route(path, async route => {
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    const current = await response.json();
    const flags = textUnavailable ?
      { phone_verification_required: true, phone_verification_available: false } :
      { upload_mode: mode };
    await route.fulfill({ response, json: { ...current, ...flags } });
  });
  try {
    for (const route of routes) {
      const width = route === "/app" ? 320 : 1440;
      await page.setViewportSize({ width, height: 780 });
      await openAccessPage(route, path);
      // Chromium can discard a response body across navigation. Require the policy's effect
      // on the new document, including the reason, available actions and recovery.
      await main.getByRole("heading", {
        name: textUnavailable ? "Phone codes unavailable" : "Controlled uploads only", exact: true,
      }).waitFor();
      await checkNoFileControls(page);
      assert.equal(await page.locator('input[type="tel"], #mo-phone-number, #mo-phone-code').count(), 0);
      assert(await page.locator(".check-action button").isDisabled());
      const action = main.getByRole("link", {name: textUnavailable ? "Contact support" : "Organization controls"});
      assert.equal(await action.getAttribute("href"), textUnavailable ? "/contact#general" : "/app/decisions/controls");
      await fits();
      await frame(mode + "-" + route.split("/").pop() + "-" + width);
      await checkNoFileControls(page);
    }
    assert.deepEqual(posts.slice(start).filter(path => /\/(phone|validate|batch|uploads)(\/|$)/.test(path)), []);
  } finally {
    await page.unroute(path);
    await page.setViewportSize(before);
  }
  await main.getByRole("button", { name: "Check access again" }).tap();
  await selectButton.waitFor({ state: "attached" });
  verified({ simulated: mode, routes, submittedFiles: 0, messagesSent: 0, recovered: true });
}

async function proveRoleAndBatch(usage) {
  const orgs = "**/api/proxy/orgs";
  const before = page.viewportSize();
  const { transfers, recordTransfer } = watchFileTransfers();
  const start = posts.length;
  let available = false;
  try {
    step("A read-only account can open saved parts even if its organization role is admin");
    await page.route(orgs, async route => {
      const response = await route.fetch();
      const data = await response.json();
      assert.equal(data.organizations.find(o => o.is_active)?.org_role, "admin");
      await route.fulfill({ response, json: { ...data, account_can_write: false } });
    });
    await page.setViewportSize({ width: 320, height: 740 });
    await openAccessPage("/app/check", orgs);
    const readOnly = main.getByRole("note", { name: "Read-only access" });
    await readOnly.getByText(/Your account is read-only/).waitFor();
    assert.equal(await page.locator('input[type="file"]').count(), 0);
    assert(await page.locator(".check-action button").isDisabled());
    const parts = readOnly.getByRole("link", { name: "Open your parts" });
    assert.equal(await parts.getAttribute("href"), "/app/parts");
    await fits();
    await frame("account-read-only-320");
    await parts.tap();
    await page.waitForURL(base + "/app/parts");
    await main.getByRole("heading", { name: "Parts", exact: true }).waitFor();
    await main.getByText("No parts", { exact: true }).waitFor();
    await page.unroute(orgs);
    verified({ simulated: "read-only account", picker: false, savedPartsReachable: true });

    step("A Pro single check stays available when text delivery holds a free batch");
    await page.route(usage, async route => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.fulfill({ response, json: { ...await response.json(),
        plan: "pro", phone_verification_required: false, phone_verification_available: available,
        catalog: { eligible: true, unlimited: false, cap: 7, remaining: 7, used: 0, reserved: 0, phone_verification_required: true },
      } });
    });
    for (const width of [1440, 320]) {
      await page.setViewportSize({ width, height: 820 });
      await openAccessPage("/app/many?new=1", usage);
      const notice = page.getByRole("heading", { name: "Phone codes unavailable for batches" });
      await notice.waitFor();
      await page.getByRole("heading", { name: "Recent batches" }).waitFor();
      assert.equal(await page.locator('input[type="file"]').count(), 1);
      assert.equal(await page.locator('input[type="file"]').getAttribute("aria-label"), "Check a part (top bar file picker)");
      assert.equal(await page.locator('input[type="tel"], #mo-phone-number, #mo-phone-code').count(), 0);
      assert(await page.locator(".check-action button").isEnabled());
      await notice.scrollIntoViewIfNeeded();
      await fits();
      await frame("batch-sms-held-" + width);
    }
    available = true;
    await page.getByRole("button", { name: "Check access again" }).tap();
    await page.getByRole("button", { name: "Choose a folder", exact: true }).waitFor();
    assert.deepEqual(transfers, []);
    assert.deepEqual(posts.slice(start).filter(path => /\/(phone|validate|batch|uploads)(\/|$)/.test(path)), []);
    verified({ simulated: "batch phone only", recentBatches: true, singlePicker: true, retry: true, filesSent: 0 });
  } finally {
    await page.unroute(orgs);
    await page.unroute(usage);
    page.off("request", recordTransfer);
    await page.setViewportSize(before);
  }
}

// Home is ready when the signed-in workspace and allowance agree with the visible action.
async function openCheckHome(userId, {
  phone = false,
  open = () => page.goto(base + "/app", { waitUntil: "domcontentloaded" }),
} = {}) {
  const state = { expected: phone ? "phone" : "picker" };
  async function read(path, key, matches) {
    // A secondary /orgs read from the departing Home can still be in flight.
    const request = await page.waitForRequest(req => req.method() === "GET" && pathOf(req) === path);
    const check = { sameAccount: request.headers()["x-scalecad-account-id"] === String(userId) };
    state[key] = check;
    assert(check.sameAccount);
    const response = await request.response();
    check.status = response?.status() ?? "cancelled";
    assert.equal(check.status, 200);
    check.matches = matches(await response.json());
    assert(check.matches);
  }
  async function arrive() {
    await open();
    await page.waitForURL(base + "/app", { waitUntil: "domcontentloaded" });
    await Promise.all([
      main.getByRole("heading", { name: "Check your first part", exact: true }).waitFor(),
      (phone ? verifyPhone : selectButton).waitFor(),
    ]);
  }
  try {
    await Promise.all([
      read("/api/proxy/orgs", "membership", orgs =>
        !!orgs.active_org_id && orgs.organizations.some(o => o.is_active && o.org_id === orgs.active_org_id)),
      read("/api/auth/me/usage", "usage", usage => usage.phone_verification_required === phone),
      arrive(),
    ]);
  } catch (error) {
    journey.accessFailure = { ...state, onHome: page.url() === base + "/app" };
    throw error;
  }
}

async function proveWorkspaceAccess(userId) {
  step("Wait for access before offering a picker, then recover from a failed lookup");
  const path = "**/api/auth/me/usage";
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  await page.route(path, async route => {
    await pending;
    await route.fulfill({ status: 503, headers: { "x-journey-test": "retry" }, json: {} });
  });
  const top = page.locator(".check-action");
  try {
    await page.goto(base + "/app", { waitUntil: "domcontentloaded" });
    await main.getByText("Checking upload access…", { exact: true }).first().waitFor();
    assert(await top.getByRole("button", { name: "Check a part", exact: true }).isDisabled());
    assert.equal(await page.getByTestId("home-drop").count(), 0);
    await frame("access-pending");
  } finally {
    release();
  }
  const retry = main.getByRole("button", { name: "Retry access", exact: true }).first();
  await retry.waitFor();
  assert.equal(await page.getByTestId("home-drop").count(), 0);
  assert.equal(await top.getByRole("button", { name: "Check a part", exact: true }).count(), 0);
  await fits();
  await frame("access-failed");
  await page.unroute(path);
  await retry.tap();
  await selectButton.waitFor();
  assert(await top.getByRole("button", { name: "Check a part", exact: true }).isEnabled());
  verified({ simulated: "delayed and refused usage", submittedFiles: 0 });

  step("Viewers get an explanation before choosing or dropping a file");
  const memberships = "**/api/proxy/orgs";
  await page.route(memberships, async route => {
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    const current = await response.json();
    current.organizations = current.organizations.map(o => ({ ...o, org_role: "viewer" }));
    await route.fulfill({ response, json: current });
  });
  for (const screen of ["/app", "/app/check"]) {
    await page.goto(base + screen, { waitUntil: "networkidle" });
    await main.getByText(/Ask an admin for member access/).first().waitFor();
    assert(await top.getByRole("button", { name: "Check a part", exact: true }).isDisabled());
    assert.equal(await page.getByTestId("home-drop").count(), 0);
    assert.equal(await main.locator('input[type=file]').count(), 0);
    await fits();
    if (screen === "/app") {
      await main.getByRole("heading", { name: "Review saved parts" }).waitFor();
      assert.doesNotMatch(await main.innerText(), /check your first|free checks|use one check|check another part/i);
      assert.equal(await main.getByRole("link", { name: "Open your parts" }).getAttribute("href"), "/app/parts");
    }
    await frame(screen === "/app" ? "viewer-home" : "viewer-check");
  }
  await page.unroute(memberships);
  verified({ simulated: "viewer", submittedFiles: 0 });

  step("An account with no membership can reach help and recover after an invitation");
  await page.route(memberships, route => route.fulfill({
    status: 200, json: { active_org_id: null, organizations: [] },
  }));
  try {
    await page.goto(base + "/app/check", { waitUntil: "domcontentloaded" });
    await main.getByRole("heading", { name: "No workspace connected" }).waitFor();
    assert.equal(await page.locator('input[type=file],canvas').count(), 0);
    assert.equal(await page.getByTestId("home-drop").count(), 0);
    assert.equal(await main.getByRole("link", { name: "contact support" }).getAttribute("href"), "/contact#general");
    await main.getByRole("button", { name: "Sign out on all devices" }).waitFor();
    await fits();
    await frame("no-membership");
  } finally {
    await page.unroute(memberships);
  }
  await openCheckHome(userId, { open: () => main.getByRole("button", { name: "Check access again" }).tap() });
  verified({ simulated: "no membership", recovered: true, submittedFiles: 0 });
}

async function privacy() {
  step("Privacy choices open only on request and can be declined");
  const choices = page.getByRole("button", { name: "Privacy choices", exact: true });
  const dialog = page.getByRole("dialog", { name: "Privacy choices" });
  assert.equal(await page.getByRole("dialog").count(), 0);
  await choices.click();
  await dialog.waitFor();
  await fits();
  assert.equal(await dialog.locator("input:checked").count(), 0);
  await frame("privacy");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await choices.click();
  await dialog.getByRole("button", { name: "Decline all" }).click();
  await dialog.waitFor({ state: "hidden" });
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("scalecad_privacy_choices_v3")));
  assert.deepEqual([saved?.analytics, saved?.recordings, saved?.visitors], [false, false, false]);
  verified();
}

const makePart = (name, length) => {
  const mesh = new Mesh(new BoxGeometry(length, 20, 12));
  const bytes = new STLExporter().parse(mesh, { binary: true });
  return { name, mimeType: "model/stl", buffer: Buffer.from(bytes.buffer) };
};

async function unobstructed(locator) {
  return locator.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight
      && [0.1, 0.5, 0.9].every(y => el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height * y)));
  });
}

async function waitForPriceAccess(matches, open, capture) {
  // Hold the real response so the browser must wait for permission before
  // it can focus (or measure an opening of) the requested price.
  const access = url => url.pathname === "/api/proxy/usages/record-access" && matches(url);
  let request, value, release;
  const pending = new Promise(resolve => { release = resolve; });
  const hold = async route => {
    await pending;
    await route.continue();
  };
  await page.route(access, hold);
  try {
    [request, value] = await Promise.all([page.waitForRequest(r => access(new URL(r.url())), {timeout:120_000}), open()]);
    await page.getByText("Checking access to this price…", { exact: true }).waitFor();
    assert.equal(await page.getByRole("complementary", { name: "The answer" }).count(), 0);
    await frame(capture);
    const allowed = page.waitForResponse(r => access(new URL(r.url())));
    release();
    const checked = await allowed;
    assert.equal(checked.status(), 200);
    assert.equal((await checked.json()).available, true);
  } finally {
    release();
  }
  // Removing a live handler can resume a paused request a second time.
  await page.waitForLoadState("networkidle");
  await page.unroute(access, hold);
  return { recordId: new URL(request.url()).searchParams.get("record_id"), value };
}

async function openCosts(result, mobile) {
  const panel = page.getByRole("status", { name: "Checked", exact: true });
  const ready = panel.getByRole("button", { name: "Open result", exact: true });
  const materials = panel.getByRole("radiogroup", { name: "Material class" });
  await materials.waitFor();
  assert.equal(await materials.getByRole("radio", { checked: true }).count(), 0);
  await panel.getByText(/Prices use plastic, the default\./).waitFor();
  for (const choice of await materials.getByRole("radio").all()) {
    assert(await unobstructed(choice), "A material choice is covered at the original result size");
  }
  if (mobile) {
    await page.setViewportSize({width: 320, height: 568});
    await panel.getByRole("button", { name: "Close", exact: true }).focus();
    await page.keyboard.press("Tab");
    const plastic = materials.getByRole("radio", { name: "Plastic", exact: true });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert(await plastic.evaluate(button => button === document.activeElement), "Material stays in keyboard order");
    assert(await unobstructed(plastic), "File actions must not cover the focused choice");
    await frame("material-320");
  }
  assert(await unobstructed(ready), "Result action must stay visible");
  await waitForPriceAccess(
    url => url.searchParams.get("record_id") === result.id,
    async () => { await ready.tap(); await panel.waitFor({state: "hidden"}); },
    mobile ? "access-price-320" : "access-price-1440",
  );
  const modes = page.getByRole("navigation", { name: "Questions about this part" });
  const costTab = modes.getByRole("button", { name: /^Cost/ });
  const sheet = page.getByRole("complementary", { name: "The answer" });
  // The inactive Specs form remains mounted to preserve edits. Target the actual process answer.
  const answerTitle = sheet.getByRole("heading", { name: "Ways to make it", exact: true });
  await answerTitle.waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "The answer");
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await frame(mobile ? "opened-320" : "opened-1440");
  assert.equal(await page.getByRole("button", { name: "Skip tips" }).count(), 0, "Open result must show the answer directly");
  assert(await unobstructed(costTab), "The Cost tab is covered after opening the result");
  if (mobile) {
    assert(await unobstructed(answerTitle), "Open result must show the answer without scrolling past the model");
    assert(await sheet.evaluate(el => el === document.activeElement), "Focus the result the visitor opened");
    const preview = page.getByRole("region", { name: "The part", exact: true });
    const model = preview.getByRole("button", { name: /^The part\. Drag/ });
    await model.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await frame("model-320");
    const [meta, body, tools] = await Promise.all([preview.locator(".hud"), model, preview.locator(".ptools")].map(el => el.boundingBox()));
    assert(meta.y + meta.height <= body.y && body.y + body.height <= tools.y, "File details or controls overlap the model");
    assert(await unobstructed(model), "Model interaction must stay visible");
    await modes.getByRole("button", { name: /^Process/ }).tap();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "The answer");
    assert(await unobstructed(answerTitle), "Process returns to the visible result");
    const header = page.locator("header.bar");
    const top = await header.locator(".brand, .check-action button, .bell, .av").evaluateAll(items =>
      items.map(item => { const r = item.getBoundingClientRect(); return r.top + r.height / 2; }));
    assert.equal(top.length, 4);
    assert(Math.max(...top) - Math.min(...top) < 2, "Account control wrapped onto its own line");
  }
  await costTab.tap();
  const group = sheet.getByText(/^At [\d,]+, cheapest first$/);
  await group.waitFor();
  async function verifyPrices() {
    const quantity = Number((await group.innerText()).match(/[\d,]+/)[0].replaceAll(",", ""));
    const values = result.estimates.filter(row => row.quantity === quantity && finishedEstimate(row))
      .map(row => row.unit_cost_usd).filter(Number.isFinite).map(expectedUnit);
    const ranking = sheet.locator(".rank .mr .c.num");
    await ranking.first().waitFor();
    const displayed = (await ranking.allInnerTexts()).map(v => v.trim());
    assert(displayed.length > 0, "Expected unit costs");
    let prior = -1;
    for (const value of displayed) {
      const index = values.indexOf(value);
      assert.notEqual(index, -1, "Displayed unit cost differs from the estimate at the shown quantity");
      values.splice(index, 1);
      const amount = Number(value.replace(/[$,]/g, ""));
      assert(amount >= prior, "The lowest cost must appear first");
      prior = amount;
    }
    return { quantity, displayedCostsMatched: displayed.length };
  }
  const initial = await verifyPrices();
  const orders = page.getByRole("group", { name: "Quantity", exact: true });
  const sizes = orders.getByRole("button");
  const counts = await sizes.count();
  assert(counts > 1, "Expected multiple measured quantities");
  if (mobile) {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await frame("arrival-cost-320");
    assert(await unobstructed(orders), "Cost must lead to order sizes without another scroll");
  }
  await fits();
  await frame(mobile ? "cost-320" : "cost-1440");
  if (mobile) {
    const rows = sheet.locator(".rank button");
    const fullNames = await rows.evaluateAll(els => els.every((row, i) =>
      row.querySelector("b").scrollWidth <= row.querySelector("b").clientWidth + 1
      && row.querySelector("small").scrollWidth <= row.querySelector("small").clientWidth + 1
      && (i === 0 || row.getBoundingClientRect().top >= els[i-1].getBoundingClientRect().bottom - 1)));
    assert(fullNames, "Process names and route details must fit without overlap");
    for (const choice of await sizes.all()) {
      assert(await unobstructed(choice), "Covered phone quantity");
    }
    await sizes.last().tap();
    const updated = await verifyPrices();
    assert.equal(updated.quantity, Number((await sizes.last().innerText()).replaceAll(",", "")));
    assert.notEqual(updated.quantity, initial.quantity);
    await frame("cost-quantity-320");
    await orders.getByRole("button", { name: initial.quantity.toLocaleString("en-US"), exact:true }).tap();
    assert.deepEqual(await verifyPrices(), initial);
    await rows.first().evaluate(row => row.scrollIntoView({block:"center", behavior:"instant"}));
    await frame("cost-rows-320");
    await rows.first().focus();
    for (let i = 1; i < initial.displayedCostsMatched; i++) {
      await page.keyboard.press("Tab");
      assert(await rows.nth(i).evaluate(btn => btn === document.activeElement), "Price order is also tab order");
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if (!await unobstructed(rows.nth(i))) {
        await frame("covered-cost-" + i);
        assert.fail("Focused cost row " + (i + 1) + " is covered by the navigation");
      }
    }
    await frame("last-cost-320");
  } else {
    const slider = page.getByRole("slider", { name: "Quantity", exact: true });
    for (const [width, height] of [[1280, 720], [1024, 768], [901, 768], [1440, 900]]) {
      await page.setViewportSize({width, height});
      await orders.evaluate(el => el.scrollIntoView({block:"center", behavior:"instant"}));
      await page.waitForFunction(() => {
        const plot = document.querySelector(".cost-plot");
        return plot && Math.abs(plot.querySelector("svg").viewBox.baseVal.width - plot.clientWidth) <= 1;
      });
      await frame("chart-" + width);
      for (const choice of await sizes.all()) {
        assert(await unobstructed(choice), "The answer covers a quantity at " + width);
      }
      const panelBox = await sheet.boundingBox();
      const plotBox = await slider.boundingBox();
      assert(plotBox.x + plotBox.width < panelBox.x, "The chart runs under the answer");
      await sizes.first().tap();
      assert.equal((await verifyPrices()).quantity, Number((await sizes.first().innerText()).replaceAll(",", "")));
      await sizes.last().tap();
      assert.equal((await verifyPrices()).quantity, Number((await sizes.last().innerText()).replaceAll(",", "")));
    }
    for (const key of ["Home", "End"]) {
      await slider.press(key);
      const bound = await slider.getAttribute(key === "Home" ? "aria-valuemin" : "aria-valuemax");
      await page.waitForFunction(target => document.querySelector(".chart-hit")?.getAttribute("aria-valuenow") === target, bound);
      await slider.evaluate(el => Promise.all(el.parentElement.getAnimations({ subtree:true }).map(a => a.finished)));
      await frame("cost-" + key.toLowerCase());
      assert(await slider.evaluate(el => {
        const card = el.closest(".card");
        const edge = card.getBoundingClientRect();
        const labels = [...card.querySelectorAll(".crossover, .cost-caption b")];
        return labels.length === 2 && labels.every(label => {
          const r = label.getBoundingClientRect();
          return r.left >= edge.left && r.right <= edge.right && r.top >= edge.top && r.bottom <= edge.bottom + 1 && label.scrollWidth <= label.clientWidth + 1
            && (r.bottom <= el.getBoundingClientRect().top || r.top >= el.getBoundingClientRect().bottom);
        });
      }), "Selected cost and crossover must stay within the chart at either quantity limit");
      assert.match(await slider.getAttribute("aria-valuetext"), /selected/i);
    }
    // Keep keyboard access to the answer after the progress panel has gone.
    await modes.getByRole("button", { name: /^Process/ }).press("Enter");
    await answerTitle.waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "The answer");
    await frame("process-return-1440");
  }
  return { ...initial, quantityButtons: counts, changedQuantityMatched: true, processFocus: true };
}

const afterPost = path => page.waitForResponse(
  res => res.request().method() === "POST" && new URL(res.url()).origin === base && pathOf(res) === path,
  { timeout: 120_000 });

async function savedPrice(file, priced) {
  const hash = createHash("sha256").update(file.buffer).digest("hex");
  assert.equal(priced.status(), 200);
  const { saved, estimates, material_class, assumptions } = await priced.json();
  assert(saved?.id, "Expected a saved decision");
  const record = await readSavedDecision(context.request, base, saved.id);
  assert.equal(record.mesh_hash, hash);
  assert.equal(record.filename, file.name);
  assert.equal(record.result.material_class, material_class);
  assert.deepEqual(record.result.assumptions.find(item => item.name === "material_class"),
    assumptions.find(item => item.name === "material_class"));
  assert.deepEqual(record.result.estimates, estimates);
  return { id: saved.id, hash, estimates, material: material_class, stored: record.result };
}

async function result(file, action) {
  const [measured, priced] = await Promise.all([expectStatus(afterPost(validate)), afterPost(cost), action()]);
  const { geometry, filename } = await measured.json();
  assert.equal(filename, file.name);
  assert.equal(geometry.is_watertight, true);
  const receipt = await savedPrice(file, priced);
  assert.equal(receipt.material, "polymer");
  assert.equal(receipt.stored.assumptions.find(item => item.name === "material_class")?.provenance, "DEFAULT");
  const { hash } = receipt;
  await page.waitForURL(url => url.pathname === "/app/part/" + hash);
  await page.getByText(file.name, { exact: false }).filter({ visible: true }).first().waitFor();
  await page.waitForLoadState("networkidle");
  const progress = page.getByRole("status", { name: "Checked", exact: true });
  await progress.getByText("Record saved", { exact: true }).waitFor();
  const summary = await progress.innerText();
  assert.doesNotMatch(summary, /Held on this device|same file, same result|not saved/i);
  assert.match(summary, /Prices depend on material and quantity\./);
  await fits();
  return { ...receipt, volume: geometry.volume_mm3 };
}

async function checkUploadNotice() {
  const drop = page.getByTestId("home-drop");
  const notice = drop.getByText(workspaceAudience);
  const choose = drop.getByText("Choose file", { exact: true });
  await notice.waitFor();
  assert.match(await notice.innerText(), /Only upload files you have permission to share/);
  assert(await unobstructed(notice), "The workspace notice is covered");
  assert(await unobstructed(choose), "Choose file is covered");
  const copy = await notice.boundingBox();
  const action = await choose.boundingBox();
  assert(copy.y + copy.height <= action.y, "The workspace notice must precede Choose file");
  return drop.getByRole("link", { name: "Your files and data", exact: true });
}

async function checkAllowance(width, height) {
  const form = page.locator("#v4-signup");
  const rule = form.locator("details").filter({ hasText: "What counts?" });
  const toggle = rule.locator("summary");
  const details = rule.locator("p");
  const keyboard = width === 1440;
  const email = form.locator('input[type="email"]');
  const before = posts.length;
  assert.match(await form.innerText(), /Free checks don’t reset/);
  assert.equal(await details.isVisible(), false);
  if (keyboard) {
    await email.focus();
    await email.press("Tab");
    assert(await toggle.evaluate(el => document.activeElement === el));
    await toggle.press("Enter");
  } else {
    await toggle.tap();
  }
  await details.waitFor();
  assert.match(await details.innerText(), /new file uses 1 check.*same name and contents uses none.*quantities or materials.*delete a part/s);
  await fits();
  await frame("allowance-" + width);
  if (keyboard) await toggle.press("Space");
  else await toggle.tap();
  await details.waitFor({ state: "hidden" });
  if (keyboard) {
    await toggle.press("Tab");
    assert(await form.locator('input[type="password"]').evaluate(el => document.activeElement === el));
  }
  for (const [address, kind] of [["reader@company.example", "Work"], ["reader@gmail.com", "Personal"]]) {
    await email.fill(address);
    await form.getByText(kind + " email. Free checks don’t reset.", { exact: false }).waitFor();
    assert.equal(await details.isVisible(), false);
    await fits();
  }
  await email.fill("");
  await toggle.getByText("Free to start", { exact: true }).waitFor();
  assert(await account.evaluate((button, height) => button.getBoundingClientRect().bottom <= height, height));
  assert.deepEqual(posts.slice(before).filter(path => [signup, validate, cost].includes(path)), []);
  return { checksExplained: true, allowanceVia: keyboard ? "keyboard" : "touch", tiers: ["work","personal"] };
}

try {
  const finishPublic = watchPublicFiles(page);
  for (const [width, height] of [[1440, 900], [320, 568], [390, 844]]) {
    step("One tap from homepage to a two-field signup at " + width);
    await page.setViewportSize({ width, height });
    const bounds = await home();
    assert(await banner.getByRole("link", { name: "Sign in", exact: true }).isVisible());
    await frame("home-" + width);
    await entry().tap();
    await page.waitForURL(base + "/signup");
    await checkPasswordSignup(page);
    const privacy = page.getByRole("link", { name: "Account privacy", exact: true });
    assert.equal(await privacy.getAttribute("href"), "/privacy#collect");
    assert(await privacy.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const submit = document.querySelector("button[form=v4-signup]");
      return rect.top >= 0 && rect.bottom < innerHeight && rect.bottom < submit.getBoundingClientRect().top;
    }), "Account privacy must be visible before submitting");
    const note = page.locator("[data-signup-notice]");
    const notice = await note.innerText();
    assert.match(notice, /sign-in method and visit dates to Notion/);
    assert.match(notice, /excludes passwords and CAD files/);
    assert.match(notice, /Analytics is a separate choice/);
    assert.doesNotMatch(notice, /sign-in details/);
    assert.equal(await note.getByRole("link", { name: "Terms", exact: true }).getAttribute("href"), "/terms");
    await page.evaluate(() => document.fonts.ready);
    const disclosure = await account.evaluate(button => {
      const note = document.querySelector("[data-signup-notice]");
      const copy = note.getBoundingClientRect();
      const submit = button.getBoundingClientRect();
      return {
        noticeBeforeAction: Boolean(note.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING) &&
          copy.height > 0 && copy.top >= 0 && copy.bottom <= submit.top,
        submitBottom: Math.ceil(submit.bottom), submitHeight: Math.round(submit.height),
      };
    });
    assert(disclosure.noticeBeforeAction && disclosure.submitHeight >= 44);
    assert(disclosure.submitBottom <= height, "Signup notice and action must fit together");
    await fits();
    assert.equal(await page.locator('#v4-signup input[type="tel"]').count(), 0);
    await page.getByText(/Free checks don’t reset/).waitFor();
    await frame("signup-" + width);
    const allowance = await checkAllowance(width, height);
    if (width !== 390) {
      await privacy.tap();
      await page.waitForURL(base + "/privacy#collect");
      const intro = main.getByText(publicAudience);
      await center(intro);
      assert(await unobstructed(intro));
      await checkNoFileControls(page);
      if (width === 320) await frame("privacy-audience-320");
      disclosure.privacyAudience = true;
    }
    verified({ ...bounds, ...disclosure, ...allowance, width, fields: 2 });
    if (width !== 390) {
      await home();
      await tour(width);
    }
  }

  step("Switch between signup and sign in without submitting anything");
  await page.getByRole("link", { name: "Have an account? Sign in" }).tap();
  await page.waitForURL(base + "/login");
  await checkNoFileControls(page);
  await page.getByRole("link", { name: "New here? Create an account" }).tap();
  await page.waitForURL(base + "/signup");
  await page.reload({ waitUntil: "networkidle" });
  await checkPasswordSignup(page);

  // A slow invite lookup must never turn a team signup into a separate account.
  const invitation = "**/api/auth/invite";
  let proceed;
  const release = new Promise(resolve => { proceed = resolve; });
  await page.route(invitation, async route => {
    await release;
    await route.fulfill({ json: { org_name: "Fixture team", role: "member", email: "invited@shop.example" } });
  });
  try {
    await Promise.all([
      page.waitForRequest(request => pathOf(request) === "/api/auth/invite" && request.method() === "POST"),
      page.goto(base + "/signup?invite=" + randomUUID(), { waitUntil: "domcontentloaded" }),
    ]);
    await page.getByRole("status").filter({ hasText: "Checking your invitation" }).waitFor();
    assert(await account.isDisabled());
    assert(await page.locator("#email").isDisabled());
    assert.equal(await page.locator("#v4-signup .chipline").count(), 0);
  } finally {
    proceed();
  }
  await page.getByText("Joining Fixture team", { exact: true }).waitFor();
  assert(await page.locator("#email").evaluate(input => input.readOnly && input.value === "invited@shop.example"));
  assert(await account.isEnabled());
  assert.equal(await page.locator("#v4-signup .chipline").count(), 0);
  assert.doesNotMatch(await page.locator("#v4-signup").innerText(), /free checks|what counts|free to start/i);
  await page.unroute(invitation);
  verified({ invitationWaited: true, skippedPersonalAllowance: true });
  step("A missing public link offers a readable way back");
  const missing = await page.goto(base + "/missing-website-journey", { waitUntil: "networkidle" });
  assert.equal(missing.status(), 404);
  await page.getByRole("heading", { name: "We can’t find this page." }).waitFor();
  await fits();
  await frame("missing");
  await page.getByRole("link", { name: "Back to ScaleCAD" }).tap();
  await page.waitForURL(base + "/");
  await entry().waitFor();
  verified();
  await home();
  await privacy();
  await explore();

  step("The video has a working alternative when media is blocked");
  await page.setViewportSize({ width: 390, height: 844 });
  const moviePath = "**/tour/inside-scalecad.mp4";
  await page.route(moviePath, route => route.abort("failed"));
  await home();
  await main.getByRole("link", { name: "Watch demo", exact: true }).tap();
  const movie = page.getByRole("dialog", { name: "Inside ScaleCAD" });
  await movie.getByRole("alert").waitFor();
  await movie.getByRole("link", { name: "Explore the steps" }).tap();
  await page.waitForURL(url => url.hash === "#how-it-works");
  await page.unroute(moviePath);
  verified();

  step("Recover from an unavailable signup service without losing the form");
  await home();
  await entry().tap();
  await page.waitForURL(base + "/signup");
  await checkPasswordSignup(page);
  assert.deepEqual(posts.filter(path => [signup, validate, cost].includes(path)), []);
  const email = "part-" + randomUUID() + "@example.com";
  const password = "Q7!" + randomBytes(16).toString("hex");
  await page.locator("#email").fill("previous@shop.example");
  await page.locator("#password").fill("Q7!" + randomBytes(16).toString("hex"));
  // Password managers can fill both fields without firing input events.
  await page.locator("#v4-signup").evaluate((form, visible) => {
    form.elements.namedItem("email").value = visible.email;
    form.elements.namedItem("password").value = visible.password;
  }, { email, password });
  await page.route("**" + signup, route => route.fulfill({
    status: 503, headers: { "x-journey-test": "retry" }, json: {},
  }), { times: 1 });
  const [attempt] = await Promise.all([
    page.waitForRequest(request => request.method() === "POST" && pathOf(request) === signup),
    account.tap(),
  ]);
  const body = attempt.postDataJSON();
  assert(body.email === email && body.password === password, "Submitted fields differ from autofill");
  await page.getByRole("alert").filter({ hasText: /try again/i }).waitFor();
  assert(await page.locator("#email").inputValue() === email && await page.locator("#password").inputValue() === password,
    "Refused signup lost an autofilled value");
  assert(await account.isEnabled());
  assert(await page.locator("#v4-signup").evaluate(form => form.checkValidity()));
  assert.deepEqual(posts.filter(path => [signup, validate, cost].includes(path)), [signup]);
  verified({ simulated: 503, autofillPreserved: true });

  step("Signup goes directly to a workspace without staging a file");
  // A new account should not need browser storage for a CAD upload.
  await page.evaluate(() => {
    Object.defineProperty(indexedDB, "open", { configurable: true, value: () => {
      throw new DOMException("Storage disabled", "SecurityError");
    } });
  });
  await page.route("**/api/proxy/account/phone/**", route => route.abort("blockedbyclient"));
  // Don't block navigation on the response body of the departing document.
  // The first authenticated membership read checks the caller against the new
  // session cookie. Use that same account for the phone handoff checks.
  const [created, identity] = await Promise.all([
    expectStatus(page.waitForResponse(res => res.request().method() === "POST" && pathOf(res) === signup)),
    expectStatus(page.waitForResponse(res => res.request().method() === "GET" && pathOf(res) === "/api/proxy/orgs")),
    account.tap(),
  ]);
  assert(!Object.hasOwn(created.request().postDataJSON(), "phone"));
  assert.deepEqual(posts.filter(path => path.startsWith("/api/proxy/account/phone/")), []);
  const userId = Number(identity.request().headers()["x-scalecad-account-id"]);
  assert(Number.isSafeInteger(userId) && userId > 0);
  await page.waitForURL(base + "/app");
  await page.getByRole("heading", { name: "Check your first part" }).waitFor();
  await assertAccount(page, email);
  await page.waitForLoadState("networkidle");
  await selectButton.waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0);
  await fits();
  await page.getByTestId("home-drop").getByText(/starts the upload and check right away/).waitFor();
  const files = await checkUploadNotice();
  await frame("workspace-390");
  await files.tap();
  await page.waitForURL(base + "/app/account/data");
  const data = page.getByRole("main", { name: "Your files and data", exact: true });
  await data.getByText("Saved to your workspace", { exact: true }).waitFor();
  const audience = data.getByRole("complementary", { name: "In short" }).getByText(workspaceAudience);
  await center(audience);
  assert(await unobstructed(audience));
  assert.match(await audience.innerText(), /Share links and quote packages can give others access/);
  await frame("workspace-audience-390");
  verified({ newAccounts: 1, mandatoryTours: 0, accountMatched: true, noticeBeforePicker: true, dataAudience: true });

  step("The provider return uses the existing session and always opens this workspace");
  const handoffPath = "/login/complete?next=%2Fsettings%2Fdeveloper";
  const handoff = await context.request.get(base + handoffPath, { maxRedirects: 0 });
  assert.equal(handoff.status(), 303);
  assert.equal(new URL(handoff.headers().location, base).href, base + "/app");
  assert.equal(handoff.headers()["set-cookie"], undefined);
  await page.goto(base + handoffPath, { waitUntil: "networkidle" });
  assert.equal(page.url(), base + "/app");
  await page.getByRole("heading", { name: "Check your first part" }).waitFor();
  await assertAccount(page, email);
  await selectButton.waitFor();
  verified({ existingSession: true, simulatedProviderReturn: true, newSessions: 0, accountMatched: true });

  await proveWorkspaceAccess(userId);
  await proveWorkspaceHold("controlled");
  await proveWorkspaceHold("phone-unavailable");
  const usage = "**/api/auth/me/usage";
  await proveRoleAndBatch(usage);
  step("A required phone check is explained before file selection and survives reload");
  let deliveryAvailable = true;
  await page.route(usage, async route => {
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    await route.fulfill({ response, json: { ...await response.json(), phone_verification_required: true, phone_verification_available: deliveryAvailable } });
  });
  await openCheckHome(userId, { phone: true });
  assert.equal(await page.getByTestId("home-drop").count(), 0);
  await frame("phone-required");
  const phoneReads = [];
  const watchPhone = request => {
    if (pathOf(request).startsWith("/api/proxy/account/phone")) phoneReads.push(request.method());
  };
  deliveryAvailable = false;
  page.on("request", watchPhone);
  await verifyPhone.tap();
  await page.waitForURL(url => url.pathname === "/app/phone" && url.searchParams.get("next") === "/app");
  await main.getByRole("heading", { name: "Phone codes unavailable", exact: true }).waitFor();
  await page.waitForLoadState("networkidle");
  assert.equal(await page.locator('input[type="tel"], #mo-phone-number, #mo-phone-code').count(), 0);
  assert(await page.locator(".check-action button").isDisabled());
  assert.equal(await main.getByRole("link", { name: "Contact support" }).getAttribute("href"), "/contact#general");
  assert.deepEqual(phoneReads, []);
  await frame("phone-held-on-return");
  page.off("request", watchPhone);
  deliveryAvailable = true;
  await main.getByRole("button", { name: "Check access again" }).tap();
  await page.locator('#mo-phone-number[aria-busy="false"]').waitFor();
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator('#mo-phone-number[aria-busy="false"]').waitFor();
  await fits();
  await frame("phone-reload");
  assert.deepEqual(posts.filter(path => path.startsWith("/api/proxy/account/phone/")), []);
  verified({ simulated: "phone required", lostDeliveryBeforePrompt: true, recovered: true, messagesSent: 0 });
  await provePhoneHandoff(userId);
  await page.unroute(usage);
  await openCheckHome(userId);
  finishPublic();

  // The visitor can now open a chooser. Reviewing the archive must still send no files.
  await checkArchiveChoice(usage);
  await page.goto(base + "/app", { waitUntil: "networkidle" });
  await selectButton.waitFor();

  step("Reject empty, unsupported and oversized files inside the workspace without uploading");
  await page.setViewportSize({ width: 320, height: 568 });
  const drop = page.getByTestId("home-drop");
  await center(drop);
  await checkUploadNotice();
  await frame("workspace-320");
  await select({ name: "empty.stl", mimeType: "model/stl", buffer: Buffer.alloc(0) });
  await drop.getByRole("alert").filter({ hasText: "empty" }).waitFor();
  await select({ name: "part.stl.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
  await drop.getByRole("alert").filter({ hasText: "STEP, STL or IGES" }).waitFor();
  await center(drop);
  await frame("invalid-320");
  await drop.evaluate(zone => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["one"], "large.step"));
    Object.defineProperty(transfer.files[0], "size", { value: 3 * 1024 ** 3 });
    zone.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }));
  });
  await drop.getByRole("alert").filter({ hasText: "over the 2 GB limit" }).waitFor();
  await fits();
  assert.deepEqual(posts.filter(path => [signup, validate, cost].includes(path)), [signup, signup]);
  verified({ fileRequests: 0, noticeBeforePicker: true });

  step("Compare a large STEP with the live checker limits before any file transfer");
  await drop.getByText(/Processing limits vary by file type/).waitFor();
  const before = posts.length;
  const { transfers, recordTransfer } = watchFileTransfers();
  try {
    const endpoint = base + "/api/proxy/uploads/capabilities?purpose=part";
    const [limits] = await Promise.all([
      page.waitForResponse(response => response.url() === endpoint),
      drop.evaluate(zone => {
        const transfer = new DataTransfer();
        transfer.items.add(new File(["fixture"], "مركز — 取付部品.step"));
        Object.defineProperty(transfer.files[0], "size", { value: 1024 ** 3 });
        zone.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }));
      }),
    ]);
    assert.equal(limits.status(), 200);
    assert.equal(limits.request().method(), "GET");
    assert.equal(limits.request().postData(), null);
    assert.equal(Number(limits.request().headers()["x-scalecad-account-id"]), userId);
    assert(limits.request().headers()["x-scalecad-workspace-id"]);
    const caps = await limits.json();
    assert.equal(caps.purpose, "part");
    assert(caps.available);
    const { web, worker } = caps.check_limits;
    assert(web.step > 0 && worker.step > 0 && worker.step < 1024 ** 3);
    const refusal = main.getByRole("alert").filter({ hasText: "This STEP file is too large to check" });
    await refusal.waitFor();
    assert.match(await refusal.innerText(), /No file was sent/);
    await center(refusal);
    await fits();
    await frame("step-size-refusal-320");
    await page.getByRole("button", { name: "Choose another", exact: true }).click();
    await main.getByRole("button", { name: "Choose a file", exact: true }).waitFor();
    assert.deepEqual(transfers, []);
    assert.equal(posts.slice(before).filter(path => path.startsWith("/api/proxy/")).length, 0);
    verified({ simulatedBytes: 1024 ** 3, fileRequests: 0, liveWorkerReport: true });
  } finally {
    page.off("request", recordTransfer);
  }
  await page.goto(base + "/app", { waitUntil: "networkidle" });
  await selectButton.waitFor();

  step("Check the first file once from the workspace and read back the private record");
  await page.setViewportSize({ width: 390, height: 844 });
  const first = makePart("Mount.stl", 30);
  await page.evaluate(() => { window.firstHomeStarted = performance.now(); });
  const one = await result(first, () => select(first));
  assert(Math.abs(one.volume - 7200) < 0.01);
  await frame("result");
  verified({ volumeMm3: one.volume, isPublic: false, matchedSha256: true });

  step("Open the mobile result and check displayed unit costs against the estimate");
  const mobileResult = await openCosts(one, true);
  verified(mobileResult);
  await page.setViewportSize({ width: 390, height: 844 });

  step("Return through Home without reloading and reopen the exact saved result");
  const records = base + "/api/proxy/cost-decisions?limit=100";
  const [fresh] = await Promise.all([
    expectStatus(page.waitForResponse(r => r.url() === records && r.request().method() === "GET")),
    page.getByRole("navigation", { name: "Main", exact: true }).getByRole("link", { name: "Home", exact: true }).click(),
  ]);
  const firstRecord = (await fresh.json()).cost_decisions[0];
  assert.equal(firstRecord.id, one.id);
  await page.waitForURL(base + "/app");
  const recent = page.getByRole("list", { name: "Recent records" });
  const item = recent.getByRole("link").filter({ hasText: first.name });
  await item.waitFor();
  const elapsedMs = await page.evaluate(() => Math.round(performance.now() - window.firstHomeStarted));
  assert(Number.isFinite(elapsedMs), "A new document would lose the first Home cache");
  assert.equal(await page.getByText("Check your first part", { exact: true }).count(), 0);
  assert.equal(await item.getAttribute("href"), "/app/part/" + one.hash + "?record=" + one.id);
  await page.getByRole("heading", { name: "Pick up where you left off" }).waitFor();
  const recentQuantity = Math.min(...firstRecord.quantities);
  assert(Number.isSafeInteger(recentQuantity) && recentQuantity > 0 && recentQuantity < mobileResult.quantity);
  const label = "for " + recentQuantity.toLocaleString("en-US") + (recentQuantity === 1 ? " part" : " parts");
  const recentSummary = item.locator("small");
  assert((await recentSummary.innerText()).includes(label + " · not reviewed"));
  await page.getByText("For " + mobileResult.quantity + " parts, the lowest estimate from a typical shop is", { exact: false }).waitFor();
  for (const width of [320, 1280, 390]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
    await item.scrollIntoViewIfNeeded();
    await fits();
    assert(await recentSummary.evaluate(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1
      && el.scrollHeight <= el.clientHeight + 1), "The recent method, quantity and status must fit");
    await frame("recent-first-" + width);
  }
  await item.click();
  await page.waitForURL(url => url.pathname === "/app/part/" + one.hash && url.searchParams.get("record") === one.id);
  await page.getByRole("heading", { name: first.name, exact: true }).waitFor();
  assert(await page.evaluate(() => typeof window.firstHomeStarted === "number"));
  verified({ reloads: 0, elapsedMs, correctRecord: true, recentQuantity, resultQuantity: mobileResult.quantity });

  step("Returning user opens the workspace in one tap");
  await home(true);
  assert.equal(await page.getByRole("link", { name: /Get started|Sign in/ }).count(), 0);
  await entry(true).tap();
  await page.waitForURL(base + "/app");
  await page.getByRole("heading", { name: "Pick up where you left off" }).waitFor();
  await assertAccount(page, email);
  assert.doesNotMatch(await page.locator("body").innerText(), /\b(?:try|run|check|use) (?:the |a )?sample\b/i);
  await frame("return-390");
  verified();

  step("Use a long multilingual name without uploading it or losing the check button");
  await page.goto(base + "/app/check", { waitUntil: "networkidle" });
  const zone = page.getByRole("group", { name: "Drop a CAD file here" });
  const choose = zone.getByRole("button", { name: "Choose a file", exact: true });
  const long = makePart("حامل-部品-" + "x".repeat(95) + ".stl", 30);
  const lookups = [];
  const watchFile = request => {
    const url = new URL(request.url());
    if (url.searchParams.has("mesh_hash") || url.pathname.includes("/uploads/multipart")) lookups.push(request.method());
  };
  page.on("request", watchFile);
  try {
    await select(long, choose);
    await zone.getByText(long.name, { exact: true }).waitFor();
    const action = zone.getByRole("button", { name: "Check it", exact: true });
    const change = zone.getByRole("button", { name: "Choose another", exact: true });
    for (const [width, height] of [[320, 568], [901, 768], [1024, 768], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      await center(action);
      await fits();
      await frame("long-" + width);
      assert(await action.isEnabled());
      assert(await unobstructed(action) && await unobstructed(change), "Both file choices must be reachable");
    }
    assert.deepEqual(lookups, [], "Choosing a file for review cannot send a fingerprint");
    assert.deepEqual(posts.filter(path => [validate, cost].includes(path)), [validate, cost]);
    verified({ fileLookups: 0, widths: [320, 901, 1024, 1440] });
  } finally {
    page.off("request", watchFile);
  }

  step("Review an archive locally from the top bar, then confirm only the intended part");
  await page.setViewportSize({ width: 320, height: 568 });
  const [membership] = await Promise.all([
    expectStatus(page.waitForResponse(r => pathOf(r) === "/api/proxy/orgs" && r.request().method() === "GET")),
    page.goto(base + "/app", { waitUntil: "domcontentloaded" }),
  ]);
  const team = (await membership.json()).organizations.find(o => o.is_active);
  assert(team?.name);
  const next = page.locator(".check-action").getByRole("button", { name: "Check a part", exact: true });
  const second = makePart("Cover.stl", 32);
  const { transfers: reviewTransfers, recordTransfer: watchReview } = watchFileTransfers();
  const confirm = zone.getByRole("button", { name: "Check it", exact: true });
  try {
    const archive = async (name, entries) => {
      const zip = await storedZip(entries.map(name => ({ name, data: new Blob([second.buffer]) })));
      return { name, mimeType: "application/zip", buffer: Buffer.from(await zip.arrayBuffer()) };
    };
    await select(await archive("assembly.zip", ["left.stl", "部品/right.stl"]), next);
    await zone.getByText(/This ZIP contains 2 CAD files/).waitFor();
    assert.equal(await confirm.count(), 0);
    await center(zone.getByText("assembly.zip", { exact: true }));
    await frame("top-zip-320");

    // Choose again from the same top bar while the check page is already open.
    await select(await archive("part.zip", ["left.stl", "notes.txt"]), next);
    await zone.getByText(/uploads the entire ZIP/).waitFor();
    await confirm.waitFor();
    await center(confirm);
    await frame("whole-zip-320");
    await zone.getByRole("button", { name: "Choose another", exact: true }).tap();
    await choose.waitFor();
    await page.setViewportSize({ width: 1440, height: 900 });
    await select(second, next);
    await zone.getByText(second.name, { exact: true }).waitFor();
    await zone.getByText(/uploads this file/).waitFor();
    await confirm.waitFor();
    assert.equal(await zone.locator("bdi").innerText(), team.name);
    await center(confirm);
    assert(await unobstructed(confirm));
    await frame("top-review-1440");
    assert.deepEqual(reviewTransfers, []);
    assert.deepEqual(posts.filter(path => [validate, cost].includes(path)), [validate, cost]);
    verified({ topBarReview: true, workspaceMatched: true, multipleParts: 2, wholeZipNotice: true, fileRequests: 0 });
  } finally {
    page.off("request", watchReview);
  }
  step("Check the confirmed part from the top bar and reopen the saved record");
  const two = await result(second, () => confirm.click());
  assert.notEqual(one.id, two.id);
  assert(Math.abs(two.volume - 7680) < 0.01);
  await frame("second-result");
  verified({ volumeMm3: two.volume, isPublic: false, matchedSha256: true });

  step("Open the desktop result and check the second part’s unit costs");
  verified(await openCosts(two, false));

  step("Part tips open from search only when requested");
  await page.keyboard.press("Control+k");
  const help = page.getByRole("dialog", { name: "Search and commands" });
  await help.getByRole("combobox").fill("Show part tips");
  await help.getByText("Show part tips", { exact: true }).click();
  const skip = page.getByRole("button", { name: "Skip tips", exact: true });
  await skip.waitFor();
  await frame("optional-tips");
  await skip.click();
  await skip.waitFor({ state: "hidden" });
  verified();

  step("Old walkthrough links and search lead to no sample actions or extra checks");
  for (const where of ["/app?welcome=1", "/app/account/billing", "/app/check?sample=1"]) {
    const res = await page.goto(base + where, { waitUntil: "networkidle" });
    assert.equal(res.status(), 200);
    assert.equal(new URL(page.url()).pathname, new URL(where, base).pathname);
    assert.doesNotMatch(await page.locator("body").innerText(), /\b(?:run|try|use|check) (?:the |a )?sample\b|\bsample (?:part|bracket)\b/i);
    await fits();
  }
  await page.getByRole("button", { name: "Choose a file", exact: true }).first().waitFor();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Search and commands" });
  await palette.getByRole("combobox").fill("sample");
  await palette.getByText(/No matches for/).waitFor();
  await page.keyboard.press("Escape");
  await palette.waitFor({ state: "hidden" });
  assert.deepEqual(posts.filter(path => [signup, validate, cost].includes(path)), [signup, signup, validate, cost, validate, cost]);
  assert.deepEqual(errors, []);
  verified({ accounts: 1, validations: 2, estimates: 2 });
  journey.passed = true;
} catch (error) {
  // Error payloads, page text and traces can include form data and session cookies.
  journey.failed = { type: error.name, at: error.stack?.match(/site-conversion\.mjs:\d+:\d+/g),
    endpointCounts: [signup, validate, cost].map(path => posts.filter(p => p === path).length), errors };
  console.error(journey.current, journey.failed);
  process.exitCode = 1;
}

try {
  await writeFile(new URL("evidence.json", out), JSON.stringify(journey, null, 2) + "\n");
  if (journey.passed) {
    // Keep conversion's two-file evidence intact, even if the pricing check fails.
    const start = posts.length;
    const proof = { commit, checks: [], passed: false };
    const reprice = async (file, action) => {
      const [priced] = await Promise.all([afterPost(cost), action()]);
      return savedPrice(file, priced);
    };
    try {
      const metal = await checkFinishedPrice({ page, base, proof, frame, fits, result, reprice });
      await checkWorkerAnswer({ page, base, proof, frame, fits, select, unobstructed, waitForPriceAccess, file: makePart("Rotor.stl", 41) });
      await checkWorkerReturn({ page, base, proof, frame, fits, select, unobstructed, file: makePart("Collar.stl", 43) });
      await checkDirectReturn({ page, base, proof, frame, fits, select, unobstructed, savedPrice, file: makePart("Collar B.stl", 47) });
      await checkMachineChange({ page, base, metal, proof, frame, fits });
      await checkRecordedOrder({ page, base, metal, proof, frame, fits });
      await checkCatalogPricing({ page, base, metal, proof, frame, fits });
      await checkInvoicePreview({ page, base, metal, proof, frame, select, center, unobstructed });
      assert.deepEqual(posts.slice(start).filter(path => [signup, validate, cost].includes(path)), [validate, cost, cost, validate, cost]);
      assert.deepEqual(errors, []);
      proof.passed = true;
    } catch (error) {
      proof.failed = { type: error.name, at: error.stack?.match(/(?:site-conversion|first-cost|first-worker|direct-return|machine-compare|cost-governance-draft-validation|catalog-pricing|invoice-preview)\.mjs:\d+:\d+/g) };
      if (new URL(page.url()).origin === base && /^\/app($|\/check$|\/part\/|\/parts\/(?:compare$|records\/)|\/many\/|\/records|\/shop\/actuals$)/.test(new URL(page.url()).pathname)) {
        await frame("finished-failure").catch(() => {});
      }
      console.error(proof.current, proof.failed);
      process.exitCode = 1;
    }
    const count = path => posts.slice(start).filter(p => p === path).length;
    proof.endpointCounts = { accounts: count(signup), validations: count(validate), estimates: count(cost) };
    await writeFile(new URL("finished-price.json", out), JSON.stringify(proof, null, 2) + "\n");
  }
} finally {
  await browser.close();
}
