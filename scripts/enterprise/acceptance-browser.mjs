// Private files and a browser-local zoom origin. Nothing is submitted.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { nativeZoom } from "./native-zoom.mjs";

const { chromium } = createRequire(new URL("../../frontend/package.json", import.meta.url))("playwright-core");
const [folder] = process.argv.slice(2);
assert(folder, "Provide a fresh output directory.");
const out = resolve(folder);
mkdirSync(out, { mode: 0o700 });
const file = (name) => join(out, name);
const cli = fileURLToPath(new URL("./acceptance.py", import.meta.url));
const checks = [],
  errors = [],
  network = [];
function rec(label, condition) {
  checks.push([label, !!condition]);
  assert(condition, label);
}
function generate(name, resume) {
  const args = [cli, "worksheet", file(name)];
  if (resume) args.push("--resume", file(resume));
  const result = JSON.parse(execFileSync(process.env.PYTHON || "python3", args, { encoding: "utf8" }));
  rec(name + " keeps the decision on hold", result.decision === "hold");
  return pathToFileURL(file(name)).href;
}
const shot = (page, name) => page.screenshot({ path: file(name + ".png"), animations: "disabled" });
async function fit(p, mode) {
  const result = await p.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - innerWidth,
    clipped: [...document.querySelectorAll("h1,h2,h3,header,main,nav,button,summary,label,li,p,small")]
      .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
      .map((el) => el.tagName),
  }));
  rec(mode + " fits without clipping", result.overflow <= 0 && !result.clipped.length);
}
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({
    offline: true,
    viewport: { width: 1280, height: 840 },
    acceptDownloads: true,
  });
  page.on("pageerror", (e) => errors.push(e.name));
  page.on("request", (r) => {
    if (!r.url().startsWith("file:")) network.push(new URL(r.url()).protocol);
  });
  page.setDefaultTimeout(4500);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const step = (name) => page.getByRole("navigation").getByRole("button", { name: new RegExp(name) });
  const status = () => page.locator("#count").innerText();
  const fresh = generate("worksheet.html");
  await page.goto(fresh);
  rec(
    "27 buyer questions and 19 documents initially open",
    (await status()).startsWith("27 open questions · 19 evidence gaps"),
  );
  rec("No access is granted", await page.getByText("Access on hold", { exact: true }).isVisible());
  rec(
    "No supplier, keys or file bodies requested",
    !(await page.locator("input[type=file],input[type=password],form").count()),
  );
  const cost = page.getByLabel(/Which costs/);
  rec("Unpriced stays explicit", (await cost.inputValue()) === "unpriced");
  await fit(page, "Desktop");
  await shot(page, "scope");
  await button("Next gap").focus();
  await page.keyboard.press("Enter");
  const tenant = page.getByLabel(/Which organization/);
  rec("Keyboard goes to first open question", await tenant.evaluate((el) => el === document.activeElement));
  const prospect = "Practice  مبنى   素材  " + "A".repeat(400);
  await tenant.fill(prospect);
  await page.getByLabel(/Which deployment/).fill("Training room");
  await cost.fill("unknown");
  rec("Unknown funding remains a gap", (await status()).startsWith("25 open questions"));
  const starts = page.getByLabel(/When does the review/);
  const ends = page.getByLabel(/When does this scope expire/);
  await starts.fill("2021-01-01T00:00:00Z");
  await ends.fill("2022-01-01T00:00:00Z");
  rec("Expired scope is a gap even if the dates are in order", (await status()).startsWith("24 open questions"));
  await starts.fill("2098-01-01T00:00:00Z");
  await ends.fill("2099-01-01T00:00:00Z");
  rec("A future start stays open", (await status()).startsWith("24 open questions"));
  await starts.fill("");
  await ends.fill("");
  await step("Evidence").click();
  const requests = await page.locator("#register .request").allTextContents();
  const checkGuidance = async (tab, mode, frame) => {
    const rows = tab.locator("#register details");
    const supplier = rows.filter({ hasText: "Named supplier access and revocation" });
    const summary = supplier.locator("summary");
    try {
      rec(
        mode + " allows missing sources and reserves synthetic data for practice",
        await tab.getByText(/Leave a row open if you have no source\. Synthetic data is for practice only/).isVisible(),
      );
      const descriptions = await rows.evaluateAll((items) =>
        items.map((item) => {
          const hint = item.querySelector(".request");
          return hint?.id && item.querySelector("select").getAttribute("aria-describedby") === hint.id && hint.textContent;
        }),
      );
      rec(
        mode + " links every source field to its original request",
        descriptions.length === 19 &&
          new Set(descriptions).size === 19 &&
          descriptions.every((text, i) => text && text === requests[i]),
      );
      await summary.click();
      await summary.evaluate(el => el.scrollIntoView({ block: "start" }));
      const request = supplier.getByText(/Ask the buyer’s procurement lead .*before and after revocation/);
      rec(
        mode + " explains supplier access without filling in an answer",
        (await request.isVisible()) &&
          (await summary.getByText("Open", { exact: true }).isVisible()) &&
          (await supplier.locator("select,input,textarea").evaluateAll((fields) =>
            fields.length === 7 && fields.every((field) => !field.value),
          )),
      );
      await fit(tab, mode + " guidance");
      if (frame) await shot(tab, "guidance-" + frame);
      await summary.click();
    } catch (error) {
      await shot(tab, "guidance-failure").catch(() => {});
      throw error;
    }
  };
  await checkGuidance(page, "New worksheet", "1280");
  const card = page.locator("details").first();
  await card.locator("summary").click();
  await card.getByLabel("Source").selectOption("simulation");
  rec("Local simulation stays separate", await card.getByText("Practice or plan only").isVisible());
  await card.getByLabel("Accountable owner").fill("Practice owner");
  await card.getByLabel("Environment").fill("Training room");
  await card.getByLabel("Redacted filename").fill("synthetic.pdf");
  await card.getByLabel("Observed at").fill("2001-02-03T00:00:00Z");
  await card.getByLabel("Renew by").fill("2099-01-01T00:00:00Z");
  await card.getByRole("textbox", { name: /leave out/ }).fill("Exercise only. No customer agreement.");
  rec("Complete metadata cannot promote a simulation", (await status()).includes("19 evidence gaps"));
  await shot(page, "simulation");
  await card.getByLabel("Source").selectOption("provider");
  rec("A claimed assurance still needs a file check", await card.getByText("Awaiting file check").isVisible());
  await card.getByLabel("Environment").fill("Different room");
  rec("Environment mismatch reopens the question", (await status()).includes("19 evidence gaps"));
  await card.getByLabel("Environment").fill("Training room");
  await card.getByLabel("Renew by").fill("2020-01-01T00:00:00Z");
  rec("An expired document cannot close a gap", (await status()).includes("19 evidence gaps"));
  await card.getByLabel("Source").selectOption("simulation");
  await step("Exceptions").click();
  await button("Add exception").click();
  const issue = page.locator("#issues");
  await issue.getByLabel("Accountable owner").fill("Data owner");
  const action = "Confirm region with buyer · موقع · " + "文".repeat(120) + "  <strong>FORM_DATA</strong>";
  await issue.getByRole("textbox", { name: /needs to change/ }).fill(action);
  await button("Add exception").click();
  await issue.getByRole("button", { name: "Remove resolved item" }).last().click();
  rec(
    "Only the selected issue leaves the list",
    (await issue.locator("textarea").count()) === 1 && (await issue.locator("textarea").inputValue()) === action,
  );
  const [copy] = await Promise.all([page.waitForEvent("download"), button("Save editable copy").click()]);
  await copy.saveAs(file("offline-copy.html"));
  await page.goto(pathToFileURL(file("offline-copy.html")).href);
  rec(
    "Opening the saved file restores exact answers without a command",
    (await tenant.inputValue()) === prospect && (await status()).endsWith("1 open exception"),
  );
  await tenant.fill("Updated privately");
  await step("Evidence").click();
  await checkGuidance(page, "Editable copy");
  await step("Handoff").click();
  rec(
    "Reopened copy preserves markup as text",
    (await page.locator("#open").textContent()).includes(action) && !(await page.locator("#open strong").count()),
  );
  const [download] = await Promise.all([page.waitForEvent("download"), button("Export draft JSON").click()]);
  await download.saveAs(file("draft.json"));
  const draft = JSON.parse(readFileSync(file("draft.json")));
  const handoff = await page.locator("#open").textContent();
  const exported = JSON.stringify(draft);
  rec(
    "Suggestions stay out of the draft and the list of open items",
    requests.every((text) => !exported.includes(text) && !handoff.includes(text)) &&
      Object.values(draft.evidence.S08).every((value) => value === ""),
  );
  rec(
    "Private export has no signer or key fields",
    Object.keys(draft).sort().join(",") === "evidence,exceptions,format,scope",
  );
  rec(
    "Export preserves an open cost and the edited tenant",
    draft.scope.cost_scope === "unknown" && draft.scope.tenant === "Updated privately",
  );
  rec(
    "Simulation and open issue survive export",
    draft.evidence.S01.kind === "simulation" &&
      draft.exceptions.length === 1 &&
      draft.exceptions[0].action === action,
  );
  const resume = generate("continued.html", "draft.json");
  await page.goto(resume);
  rec(
    "A fresh browser view restores all open items",
    (await tenant.inputValue()) === "Updated privately" && (await status()).endsWith("1 open exception"),
  );
  await step("Evidence").click();
  await checkGuidance(page, "Resumed draft");
  await step("Handoff").click();
  const list = page.locator("#open");
  rec("Every unresolved decision appears once", (await list.locator("li").count()) === 45);
  rec(
    "Pasted markup stays literal",
    (await list.textContent()).includes(action) && !(await list.locator("strong").count()),
  );
  rec(
    "Open handoff still needs independent review",
    await page.getByText(/founder, buyer security and counsel/).isVisible(),
  );
  await fit(page, "Long handoff");
  await page.emulateMedia({ media: "print" });
  rec(
    "Print contains the open list and omits the draft answers",
    (await list.isVisible()) && !(await tenant.isVisible()),
  );
  await page.pdf({
    path: file("open-items.pdf"),
    format: "A4",
    margin: { top: "12mm", right: "12mm", bottom: "12mm", left: "12mm" },
  });
  await page.emulateMedia({ media: "screen" });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 740 });
    for (const name of ["Scope", "Evidence", "Exceptions", "Handoff"]) {
      await step(name).click();
      if (name === "Evidence") {
        await checkGuidance(page, width + "px", width);
        if (!(await card.getByLabel("Source").isVisible())) await card.locator("summary").click();
      }
      await fit(page, width + " " + name);
      await page.evaluate(() => scrollTo(0, 0));
      if (width === 320) await shot(page, name.toLowerCase() + "-320");
    }
  }
  const origin = "http://127.0.0.1:50992";
  const profile = await nativeZoom(chromium, origin);
  try {
    const tab = profile.page;
    await tab
      .context()
      .route("**/*", (r) =>
        r.request().url() === origin + "/"
          ? r.fulfill({ body: readFileSync(file("continued.html")), contentType: "text/html;charset=utf-8" })
          : r.abort(),
      );
    await tab.goto(origin);
    const zoom = await profile.zoom(2);
    writeFileSync(file("zoom.json"), JSON.stringify(zoom));
    await fit(tab, "200% desktop browser zoom");
    const session = await tab.context().newCDPSession(tab);
    try {
      const { data } = await session.send("Page.captureScreenshot", { format: "png", fromSurface: true });
      const frame = Buffer.from(data, "base64");
      rec("Zoom frame covers the physical window", frame.readUInt32BE(16) === zoom.before.width);
      writeFileSync(file("zoom.png"), frame);
    } finally {
      await session.detach();
    }
    await tab.getByRole("navigation").getByRole("button", { name: /Evidence/ }).click();
    await checkGuidance(tab, "200% zoom");
  } finally {
    await profile.close();
  }
  rec("Offline worksheet made no network request", !network.length);
  rec("No page errors", !errors.length);
  console.log("Verified", checks.length, "offline review checks.");
} finally {
  writeFileSync(file("results.json"), JSON.stringify({ checks, errors, network }, null, 2));
  await browser.close();
}
