import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { assertApprovalQuantity } from "../e2e/cost-governance-draft-validation.mjs";
import { liveRecordLink, recordLinkMask, retiredRecordLink } from "../e2e/record-link-validation.mjs";
// Fusion pins literal loopback addresses. Sign in at the same origin as the tested handoff.
if (/^http:\/\/localhost:\d+$/.test(process.env.APP_URL ?? "")) {
  process.env.APP_URL = process.env.APP_URL.replace("localhost", "127.0.0.1");
}
const { checkWorkspace } = await import("./workspace-browser.mjs");

await checkWorkspace(async (workspace) => {
  const { p, rec, view, by, button, link, req, noClip, clickFor } = workspace;
  p.setDefaultTimeout(14000);
  await p.goto("/app/shop/actuals");
  const main = p.locator("main");
  await p.getByText("Nothing logged yet.", { exact: false }).waitFor();
  await view(p, "empty");
  const job = async (kind, reference, cost, expected) => {
    await by(p, "Part").fill("共同工場-" + reference + ".step");
    await by(p, "Method").selectOption("cnc_3axis");
    await by(p, "Quantity").fill("10");
    await by(p, "Kind").selectOption(kind);
    await by(p, "Source").fill(reference);
    if (cost) await by(p, "Cost each (USD)").fill(cost);
    else await by(p, "Machine hours per part").fill("0.75");
    const r = await clickFor(p, "Save job", "/ground-truth");
    rec(
      "Stored " + reference,
      r.source_type === kind && r.calibration_eligible === expected && r.source === reference,
    );
    await main.getByText("共同工場-" + reference + ".step", { exact: true }).waitFor();
  };
  await job("quote", "عرض-٠٥", "18.25", false);
  await job("invoice", "INV-03", "18.25", false);
  await job("actual", "Hours-only", "", false);
  await job("actual", "In-house", "12.50", true);
  const foreign = {
    part_id: "Foreign.step",
    process: "cnc_3axis",
    quantity: 10,
    actual_unit_cost_usd: 123,
    source: "Foreign",
    currency: "EUR",
    material_class: "steel",
    source_type: "actual",
  };
  const saved = await req(p, "ground-truth", "POST", foreign);
  rec("Original currency stays excluded", saved.data?.calibration_exclusion === "unconverted_currency");
  const post = await req(p, "ground-truth/recalibrate", "POST", {});
  rec("Fewer than eight eligible rows cannot fit", post.status === 422 && post.data?.detail?.n_real === 1);
  await p.reload();
  await main.getByText("EUR 123").waitFor();
  const text = (await main.innerText()).replace(/\s+/g, " ");
  rec(
    "Exactly one eligible cost and four excluded rows",
    /Eligible costs 1\b/i.test(text) && /Excluded 4\b/i.test(text),
  );
  rec("No invented payment or calibration claim", !/fair picture|paid a supplier|\$123/i.test(text));
  rec("Both offers retained with independent kinds", /supplier quote/i.test(text) && /supplier invoice/i.test(text));
  await view(p, "private-prices", true);
  await noClip(p, 390);
  await main.getByText("EUR 123").scrollIntoViewIfNeeded();
  await view(p, "narrow");
  await noClip(p, 320, "rtl");
  await noClip(p, 1440);
  await p.goto("/verify?welcome=1");
  const welcome = p.getByRole("dialog", { name: "What do you want ScaleCAD to help you do?", exact: true });
  await welcome.waitFor();
  await p.keyboard.press("Escape");
  await welcome.waitFor({ state: "hidden" });
  const sections = p.getByRole("navigation", { name: "Verify workspace sections", exact: true });
  await sections.getByRole("button", { name: "Calibration & truth", exact: true }).click();
  await p.getByText("real records (held-out pool)", { exact: true }).first().waitFor();
  const legacy = await p.locator("body").innerText();
  rec(
    "Legacy calibration excludes the same four rows and makes no supplier accuracy claim",
    /real records \(held-out pool\)\s*1\b/i.test(legacy) &&
      /excluded records\s*4\b/i.test(legacy) &&
      legacy.includes("This check cannot establish supplier accuracy."),
  );
  await p.getByText(/eight jobs with estimates and three held-out/).waitFor();
  const declined = p.waitForResponse(
    (r) => r.url().includes("/ground-truth/recalibrate") && r.request().method() === "POST",
  );
  await p.getByRole("button", { name: "Recalibrate", exact: true }).click();
  rec("An underpowered rebuild is refused from the visible button", (await declined).status() === 422);
  await p.getByText("Recalibration refused. Found 1 of 8", { exact: false }).first().waitFor();
  await view(p, "legacy-calibration", true);
  const seed = (...args) => JSON.parse(
    execFileSync(process.env.PYTHON || "python3", ["../scripts/enterprise/commercial_fixture.py", ...args], {
      cwd: fileURLToPath(new URL("../../backend", import.meta.url)),
      env: { ...process.env, PYTHONPATH: ".:" + (process.env.PYTHONPATH || "") },
      input: workspace.acc.email,
      encoding: "utf8",
      timeout: 120000,
    }),
  );
  const fx = seed();
  rec(
    "Packaged unsigned local client replayed the synthetic revision without demand",
    fx.archive.length === 64 && fx.url === workspace.base + "/app/parts/records/" + fx.id,
  );
  const lookup = async (status) => {
    const fresh = p.waitForResponse((r) => r.url().includes("/cost-decisions?limit=50"));
    await p.keyboard.press("Control+k");
    const palette = p.getByRole("dialog", { name: "Search and commands" });
    const query = "#" + fx.historical.slice(-6);
    const input = palette.getByRole("combobox");
    await input.fill(query);
    const records = await fresh;
    const body = await records.json();
    rec(
      "A fresh read keeps the first search for " + status,
      records.status() === 200 &&
        body.cost_decisions.some((row) => row.id === fx.historical) &&
        (await input.inputValue()) === query,
    );
    const item = palette.getByRole("option").filter({ hasText: "Historical.step" });
    const words = await item.innerText();
    rec(
      "Search reports " + status + " for the same decision",
      words.toLowerCase().includes(" · " + status) && (status === "approved" || !/approved/i.test(words)),
    );
    await view(p, "search-" + status.replaceAll(" ", "-"));
    await p.keyboard.press("Escape");
    await palette.waitFor({ state: "hidden" });
  };
  const signed = req(p, "cost-decisions/" + fx.id);
  const outside = await workspace.open(workspace.team.outside);
  const denied = await req(outside, "cost-decisions/" + fx.id);
  rec("The same handoff is unavailable in an unrelated workspace", denied.status === 404);
  const savedDraft = await signed;
  rec(
    "Server kept the original revision bytes, label and quantities",
    savedDraft.status === 200 && savedDraft.data?.id === fx.id && savedDraft.data.mesh_hash === fx.cad &&
      savedDraft.data.filename === fx.filename &&
      JSON.stringify(savedDraft.data.quantities) === JSON.stringify(fx.quantities) &&
      savedDraft.data.result.estimates.some((row) => row.quantity === 50 && Number.isFinite(row.unit_cost_usd)),
  );
  await p.goto(fx.url);
  await p.getByRole("heading", { name: fx.filename, exact: true }).waitFor();
  await p.getByText("Record " + fx.id, { exact: false }).waitFor();
  await view(p, "reopened");
  await lookup("approved");
  const { disposition_updated_at, approved_at } = savedDraft.data;
  const fusionReview = { expected_review: { disposition_updated_at, approved_at } };
  await workbenchReturn(workspace, fx, fusionReview);
  const target = "cost-decisions/" + fx.historical;
  rec("A historical CSV is available before quarantine", (await req(p, target + "/export.csv")).status === 200);
  await p.goto("/app/decisions/evidence?tab=impact");
  await p.getByRole("heading", { name: "Quarantine historical results" }).waitFor();
  await p.getByText("Shop adjustment on hold.", { exact: false }).first().waitFor();
  const held = await req(p, "supplier-evidence/impact");
  rec("An older shop adjustment is held", held.data?.promotion_blockers.includes("unverified_shop_adjustment"));
  const adjustmentId = held.data.legacy.shop_adjustment.id;
  const links = p.locator("details").filter({ has: p.getByText("Inspect adjustment links", { exact: true }) });
  const inspect = async (status, report) => {
    await links.locator("summary").press("Enter");
    await links.getByText(adjustmentId, { exact: true }).waitFor();
    const text = await links.innerText();
    const decision = report.legacy.decisions.find((d) => d.id === fx.historical);
    const adjustment = report.legacy.shop_adjustments.find((a) => a.id === adjustmentId);
    const [route] = decision.calibrated_routes;
    return (
      [fx.historical, "cnc_3axis", "250", status, "Withheld"].every((part) => text.includes(part)) &&
      !text.includes("1.35") &&
      report.promotion_blockers.includes("unverified_decision_lineage") &&
      decision.impact === "unknown" &&
      !decision.quarantined &&
      route.adjustment_id === adjustmentId &&
      route.link === "recorded" &&
      route.quantity === 250 &&
      !("cost_factor" in route) &&
      !("factor" in route) &&
      adjustment.status === status.toLowerCase() &&
      !adjustment.sources_current &&
      !Object.keys(adjustment.factors).length
    );
  };
  rec(
    "A held shop adjustment links to the saved decision without disclosing factors",
    await inspect("Held", held.data),
  );
  await noClip(p, 320, "rtl");
  await links.scrollIntoViewIfNeeded();
  await view(p, "adjustment-link-320");
  await noClip(p, 1280);
  await p.getByRole("link", { name: "Actual costs", exact: true }).first().click();
  await p.getByText("Shop adjustment on hold.", { exact: true }).waitFor();
  await noClip(p, 320);
  await p.getByText("Shop adjustment on hold.", { exact: true }).scrollIntoViewIfNeeded();
  await view(p, "held-adjustment");
  const submitted = p.waitForRequest((r) =>
    r.method() === "POST" && new URL(r.url()).pathname.endsWith("/actuals/calibration/undo"),
  );
  await p.getByRole("button", { name: "Undo held adjustment" }).click();
  const undone = await clickFor(p, "Undo it", "/actuals/calibration/undo");
  rec("Undo retires the held adjustment", undone.in_effect === null && undone.history[0].status === "undone");
  const refused = await req(p, "cost-decisions/" + fx.id + "/approve", "POST", fusionReview);
  const fusion = await req(p, "cost-decisions/" + fx.id);
  rec("Undoing the shop adjustment blocks a new approval of the same Fusion revision",
    refused.status === 409 && refused.data?.code === "decision_stale" && fusion.status === 200 &&
      fusion.data.id === fx.id && fusion.data.is_stale === true && fusion.data.stale_reason === "calibration_changed" &&
      fusion.data.approval_status === "unreviewed" && fusion.data.approved_at === null && fusion.data.is_public === false);
  const retired = p.locator(".val-hist li").filter({ hasText: "Undone" });
  await retired.getByText("Undone", { exact: true }).waitFor();
  await retired.scrollIntoViewIfNeeded();
  rec(
    "Retirement targets the displayed adjustment and never republishes a held factor",
    new URL((await submitted).url()).searchParams.get("expected") === held.data.legacy.shop_adjustment.id &&
      undone.history[0].sources_current === false &&
      !Object.keys(undone.history[0].factors).length &&
      (await retired.innerText()).includes("Factors withheld"),
  );
  await view(p, "retired-adjustment-320");
  await noClip(p, 1280);
  const run = "/app/many/report?run=" + fx.held_run;
  await p.goto(run);
  const basis = p.getByText("This report compares current observations", { exact: false });
  await basis.scrollIntoViewIfNeeded();
  rec("The run separates saved estimates from later prices", (await basis.innerText()).includes("Later estimates"));
  await view(p, "run-original");
  const downloadPdf = button(p, "Download PDF");
  const pdfLink = link(p, "Download PDF");
  rec("The PDF has no unscoped download link", !(await pdfLink.count()));
  const pdfUrl = new URL("/api/proxy/actuals/report.pdf", p.url());
  pdfUrl.searchParams.set("run", fx.held_run);
  // Keep the original binary response before Chromium converts it to a Blob.
  // A second request could produce a different generation time.
  let sent;
  await p.route(url => url.href === pdfUrl.href, async route => {
    const response = await route.fetch({ maxRedirects: 0 });
    sent = await response.body();
    await route.fulfill({ response });
  }, { times: 1 });
  const [pdf, download] = await Promise.all([
    p.waitForResponse((r) => r.request().method() === "GET" && r.url() === pdfUrl.href, { timeout: 30000 }),
    p.waitForEvent("download", { timeout: 30000 }),
    downloadPdf.click(),
  ]);
  rec("The PDF request names the signed-in account",
    await pdf.request().headerValue("x-scalecad-account-id") === String(workspace.acc.id));
  rec("The PDF request names the run's workspace",
    await pdf.request().headerValue("x-scalecad-workspace-id") === fx.report_org);
  rec("The report endpoint returns a PDF for this run",
    pdf.status() === 200 && pdf.headers()["content-type"]?.split(";")[0].trim().toLowerCase() === "application/pdf");
  const bytes = readFileSync(await download.path());
  rec("The saved report starts with a PDF signature", bytes.subarray(0, 5).toString() === "%PDF-");
  rec(
    "An eligible run shows the saved estimate basis and offers the scoped PDF",
    !!sent && bytes.equals(sent),
  );
  await p.goto("/app/decisions/evidence?tab=impact");
  await p.getByRole("heading", { name: "Quarantine historical results" }).waitFor();
  rec(
    "The hold clears after a fresh read",
    !(await p.getByText("Shop adjustment on hold.", { exact: false }).count()),
  );
  const stale = await req(p, "supplier-evidence/impact/quarantine", "POST", {
    fingerprint: held.data.legacy.fingerprint,
    reason: "Review captured before undo",
  });
  rec("A pre-undo impact review cannot quarantine the decision", stale.status === 409);
  const afterUndo = await req(p, "supplier-evidence/impact");
  rec(
    "Retired adjustment links survive undo without clearing unknown impact",
    await inspect("Undone", afterUndo.data),
  );
  await links.scrollIntoViewIfNeeded();
  await view(p, "adjustment-link-retired");
  await lookup("out of date");
  await by(p, "Reason for quarantine").fill("Unverified synthetic source");
  await p.getByRole("checkbox", { name: /reviewed the affected/ }).check();
  const stopped = await clickFor(p, "Quarantine affected results", "/impact/quarantine");
  rec(
    "Exactly the unknown lineage is quarantined",
    JSON.stringify(stopped.stale) === JSON.stringify([fx.historical]),
  );
  await p.getByText("1 decision marked stale.", { exact: true }).waitFor();
  await p.getByRole("heading", { name: "Prior cost decisions" }).waitFor();
  await view(p, "quarantined", true);
  await lookup("quarantined");
  await p.goto(run);
  await p.getByText("Run report on hold", { exact: true }).waitFor();
  for (const kind of ["report", "report.pdf"]) {
    const blocked = await req(p, "actuals/" + kind + "?run=" + fx.held_run);
    rec("Held run blocks " + kind, blocked.status === 409);
  }
  const [retried] = await Promise.all([
    p.waitForResponse((r) => r.url().endsWith("/actuals/report?run=" + fx.held_run)),
    p.getByRole("button", { name: "Retry", exact: true }).press("Enter"),
  ]);
  await p.getByText("Run report on hold", { exact: true }).waitFor();
  rec(
    "Retry keeps export unavailable on a held run",
    retried.status() === 409 && !(await downloadPdf.count()) && !(await pdfLink.count()),
  );
  await noClip(p, 320);
  await view(p, "held-run-320");
  await noClip(p, 1280);
  for (const file of ["export.csv", "export.json", "pdf"])
    rec("Held record cannot export " + file, (await req(p, target + "/" + file)).status === 409);
  rec("No current approval for a quarantined record", (await req(p, target + "/approve", "POST", {})).status === 409);
  await p.goto("/app/parts/records/" + fx.historical);
  await p.getByRole("heading", { name: "Historical.step" }).waitFor();
  const sheet = p.getByRole("complementary", { name: "The selected record" });
  rec(
    "Historic decision is readable, explicitly held and carries no sharing, approval or export action",
    (await p.getByText("Price quarantined", { exact: true }).count()) > 0 &&
      !(await sheet.getByRole("button", { name: /^(PDF|JSON|CSV of cost inputs|Approve|Share)$/ }).count()) &&
      !(await sheet.getByRole("link", { name: /^(RFQ package|Compare)$/ }).count()),
  );
  rec(
    "A held historical signoff is excluded from the current approved count",
    /0 approved/i.test(await main.innerText()),
  );
  await view(p, "read-only");
  await noClip(p, 390);
  await sheet.getByText("Price quarantined").scrollIntoViewIfNeeded();
  await view(p, "read-only-narrow");
  for (let i = 0; i < 3; i++) {
    const result = await req(p, "ground-truth", "POST", {
      ...foreign,
      part_id: "Second-" + i + ".step",
      source: "Foreign " + i,
    });
    rec("Currency still needs evidence " + i, result.data?.calibration_exclusion === "unconverted_currency");
  }
  const before = await req(p, "ground-truth");
  rec(
    "Eight logged entries include only one eligible cost",
    before.data.records.length === 8 && before.data.records.filter((r) => r.calibration_eligible).length === 1,
  );
  await p.goto("/app/setup");
  const counts = p
    .locator("main")
    .getByText(/recalibration needs/i)
    .first();
  await counts.waitFor();
  await counts.scrollIntoViewIfNeeded();
  await view(p, "setup-eligibility");
  const detail = await counts.innerText();
  rec("Setup counts only the one eligible cost", /^1 eligible cost\b/.test(detail));
  rec(
    "Setup still needs more usable examples",
    (await counts.locator("../..").getByText("Partly", { exact: true }).count()) === 1,
  );
  const summary = await req(p, "ground-truth/calibration/summary");
  rec(
    "Setup receives only the two organization counts",
    summary.data.eligible === 1 && summary.data.logged === 8 && Object.keys(summary.data).length === 2,
  );
  const next = await req(p, "ground-truth", "POST", {
    ...foreign,
    part_id: "Ninth.step",
    currency: "USD",
    source: "Internal",
  });
  rec("Ninth entry is a second eligible cost", next.data?.calibration_eligible === true);
  const delivered = p.waitForResponse((r) => r.url().endsWith("/ground-truth/calibration/summary"));
  await main.getByRole("link", { name: "Close", exact: true }).click();
  const refreshed = await (await delivered).json();
  rec("Returning home refreshes the count after the entry", refreshed.eligible === 2 && refreshed.logged === 9);
  const dismiss = p.getByRole("button", { name: "Dismiss setup" });
  await dismiss.waitFor();
  const historic = p.getByText("Historical.step", { exact: true }).first();
  await historic.scrollIntoViewIfNeeded();
  await view(p, "returning-customer");
  rec(
    "First Home labels the historical record quarantined",
    /quarantined/i.test(await historic.locator("..").innerText()),
  );
  await dismiss.click();
  const home = p.getByRole("region", { name: "Setup", exact: true });
  await home.getByText("2 eligible costs", { exact: true }).waitFor();
  await home.getByText("2 eligible costs", { exact: true }).scrollIntoViewIfNeeded();
  await view(p, "home-eligibility");
  const actualStep = home.getByText("2 eligible costs", { exact: true }).locator("..");
  rec(
    "Home does not mark calibration complete after only two jobs",
    !(await actualStep.getByText("Done", { exact: true }).count()),
  );
  await noClip(p, 1280);
  await noClip(p, 320, "rtl");
  const heldDetail = await req(p, target);
  rec("Prior approval remains in audit history", heldDetail.data.approved_at && heldDetail.data.is_stale);
  await p.goto("/app/part/" + heldDetail.data.mesh_hash + "/history");
  await p.getByText("Recheck the part before using its price", { exact: true }).waitFor();
  const history = p.getByRole("complementary", { name: "Decision history" });
  await history.getByText("none approved", { exact: true }).waitFor();
  const record = history.getByRole("button", { name: /Quarantined/i }).first();
  rec("Newest held record opens for review", (await record.getAttribute("aria-expanded")) === "true");
  await record.click();
  rec("Operator can fold the earlier information", (await record.getAttribute("aria-expanded")) === "false");
  await record.click();
  await history.getByRole("link", { name: "View earlier record" }).waitFor();
  const contents = await history.innerText();
  rec(
    "Historical price and prior signoff are excluded from current part history",
    !/some approved|\$|Largest drivers/i.test(contents),
  );
  rec(
    "Comparison disabled for the held price",
    !(await p.getByRole("link", { name: "Compare", exact: true }).count()),
  );
  await view(p, "part-history", true);
  const geometryText = await p.locator("main").innerText();
  const unavailable = !/\b(NaN|undefined|Infinity)\b|\b0 mesh triangles/.test(geometryText);
  const sizes = [
    [320, "rtl"],
    [390, "ltr"],
    [768, "ltr"],
    [900, "rtl"],
    [901, "ltr"],
    [1024, "rtl"],
    [1280, "ltr"],
  ];
  const observations = [];
  for (const [width, dir] of sizes) {
    await noClip(p, width, dir);
    await p.evaluate(() => document.fonts.ready);
    await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    const facts = await p.locator("main").evaluate((root) => {
      const area = (q) => root.querySelector(q).getBoundingClientRect();
      const head = area(".pagehead"),
        pane = area(".content"),
        list = area(".sheet");
      return {
        overlapX: Math.min(pane.right, list.right) - Math.max(pane.left, list.left),
        overlapY: Math.min(pane.bottom, list.bottom) - Math.max(pane.top, list.top),
        headGap: pane.top - head.bottom,
        clipped: [
          ...root.querySelectorAll(".kv b,.sheet .mr, .content .btn, .pagehead h1, .ph, .content .panel"),
        ].filter((e) => e.clientWidth && e.scrollWidth > e.clientWidth + 1).length,
      };
    });
    observations.push({ width, ...facts });
    if ([320, 901, 1280].includes(width)) await view(p, "history-" + width, true);
  }
  if (
    !unavailable ||
    observations.some((x) => Math.min(x.overlapX, x.overlapY) > 0.5 || x.headGap < -0.5 || x.clipped)
  )
    console.log("History geometry and layout", JSON.stringify({ unavailable, observations }));
  for (const facts of observations) {
    rec(
      facts.width + "px history keeps decisions clear of the part details",
      Math.min(facts.overlapX, facts.overlapY) <= 0.5,
    );
    rec(
      facts.width + "px history clears the heading and keeps numbers in their columns",
      facts.headGap >= -0.5 && !facts.clipped,
    );
  }
  rec("An older record never invents measurements or prints NaN", unavailable);

  // Reversing a shop adjustment retires current approvals for every older record.
  Object.assign(fx, seed("--invoice"));
  const freshInvoice = await req(p, "cost-decisions/" + fx.micro_id);
  rec("The practice invoice is checked after the adjustment reversal",
    freshInvoice.status === 200 && freshInvoice.data.mesh_hash === fx.micro && freshInvoice.data.is_stale === false);

  // Real signed prepare/commit. The response is lost after the first commit reaches PostgreSQL.
  await p.goto("/app/shop/actuals");
  await noClip(p, 390);
  const entries = [
    [fx.cad, 100, "unknown vendor estimate", "USD", "محاكاة"],
    [fx.micro, "0.60", "synthetic quote", "USD", "演習", "900"],
    [fx.cad, 300, "", "USD", "example-quote"],
    [fx.cad, 400, "actual", "SAR", "unconverted"],
    [fx.cad, 500, "invoice", "USD", "example-invoice"],
  ];
  const sheetBytes = ["File hash,Qty,Cost per 100,Invoice Currency,Process,Reference,Kind,Cycle time (seconds)", ...entries.map(
    ([part, amount, kind, currency, reference, time]) => [part, 50, amount, currency, "3-axis mill", reference, kind, time].join(","),
  )].join("\n");
  const responseFor = (endpoint) => p.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith("/actuals/" + endpoint),
  );
  const initial = responseFor("preview");
  await p.getByLabel("Choose a CSV or Excel file of your actuals").setInputFiles({
    name: "تدريب-" + "架空".repeat(25) + ".csv", mimeType: "text/csv", buffer: Buffer.from(sheetBytes),
  });
  const draft = await (await initial).json();
  rec(
    "Preview holds unknown origins and foreign currency",
    draft.summary.matched === 3 && draft.summary.error === 2 && draft.summary.test === 1 &&
      draft.rows[0].errors[0].includes("Kind") && draft.rows[3].errors[0].includes("US dollars"),
  );
  const dialog = p.getByRole("dialog");
  const source = dialog.getByRole("combobox", { name: "Source for rows without a kind" });
  const reviewRows = dialog.getByRole("button", { name: "Check 5 rows" });
  await source.waitFor();
  const priceGroup = dialog.getByRole("group", { name: "Cost is" });
  const hundred = priceGroup.getByRole("button", { name: "Per 100", exact: true });
  const timeGroup = dialog.getByRole("group", { name: "Machine time unit" });
  const seconds = timeGroup.getByRole("button", { name: "Seconds", exact: true });
  rec("The practice price stays below one cent in the preview",
      draft.mapping.source_guess === "the file has a column named “Invoice Currency”" &&
      draft.rows[1].values.cost_each === 0.006 && draft.rows[1].values.test);
  rec("A 900-second cycle previews as a quarter hour",
      draft.mapping.hours_unit === "s" && draft.rows[1].values.hours_each === 0.25 &&
      await seconds.getAttribute("aria-pressed") === "true");
  rec("A price per hundred stays separate from the order quantity",
      draft.mapping.columns.cost_per_100 === 2 && draft.rows[4].values.quantity === 50 &&
      draft.rows[4].values.cost_each === 5 && await hundred.getAttribute("aria-pressed") === "true");
  for (const width of [1280, 320, 390]) {
    await noClip(p, width, width === 320 ? "rtl" : "ltr");
    if (width === 320) {
      const counts = dialog.locator('span[aria-live="polite"]').filter({ hasText: "3 matched" });
      rec("Invoice counts read in order beside a right-to-left filename",
          await counts.evaluate((node) => getComputedStyle(node).direction === "ltr"));
    }
    for (const [name, controls] of [["time", timeGroup], ["price", priceGroup]]) {
      await controls.scrollIntoViewIfNeeded();
      const fits = await controls.evaluate((group) => {
        const buttons = [...group.querySelectorAll("button")];
        return buttons.length === 3 && buttons.every((node) => {
          const rect = node.getBoundingClientRect();
          return rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth && node.scrollWidth <= node.clientWidth + 1;
        });
      });
      rec("Invoice " + name + " controls fit " + width + "px", fits);
      await view(p, "invoice-" + name + "-" + width);
    }
  }
  const changedTime = responseFor("preview");
  await timeGroup.getByRole("button", { name: "Hours", exact: true }).click();
  const timeConflict = await (await changedTime).json();
  rec("Choosing hours blocks seconds without dropping an unrelated invoice",
      timeConflict.rows[1].status === "error" && timeConflict.rows[1].values.hours_each === null &&
      timeConflict.rows[4].status === "matched" && timeConflict.rows[4].values.cost_each === 5);
  const restoredTime = responseFor("preview");
  await seconds.click();
  const timed = await (await restoredTime).json();
  rec("Restoring seconds keeps the job marked as practice",
      timed.rows[1].values.hours_each === 0.25 && timed.rows[1].values.test && timed.rows[1].status === "matched");
  const changedPrice = responseFor("preview");
  await priceGroup.getByRole("button", { name: "Per part", exact: true }).click();
  const wrong = await (await changedPrice).json();
  rec("A conflicting price selection cannot inflate an invoice",
      wrong.rows[4].status === "error" && wrong.rows[4].values.cost_each === null &&
      wrong.rows[4].errors.some((e) => e.includes("per 100")));
  const restoredPrice = responseFor("preview");
  await hundred.click();
  const restored = await (await restoredPrice).json();
  rec("Restoring the price basis restores the reviewed amount", restored.rows[4].values.cost_each === 5 &&
      restored.summary.matched === 3 && restored.rows[3].status === "error");
  await p.route("**/actuals/preview", (route) => route.abort("failed"), { times: 1 });
  await source.selectOption("quoted");
  const refresh = dialog.getByRole("button", { name: "Refresh preview" });
  await refresh.waitFor();
  rec("A failed refresh disables the previous preview", await reviewRows.isDisabled());
  await refresh.scrollIntoViewIfNeeded();
  await view(p, "preview-failed-390");
  const changed = responseFor("preview");
  await refresh.press("Enter");
  const reviewed = await (await changed).json();
  rec("File defaults cannot replace explicit practice and invoice labels",
      reviewed.rows[1].values.test && reviewed.rows[2].values.source_type === "quote" &&
      reviewed.rows[4].values.source_type === "invoice" && reviewed.preview_sha256 !== draft.preview_sha256);
  await reviewRows.click();
  await dialog.getByText("Supplier quote", { exact: true }).waitFor();
  await dialog.getByText("Source unknown", { exact: true }).waitFor();
  const numberFirst = (element, prefix) => element.evaluate((el, text) => {
    const line = el.firstChild;
    if (line?.nodeType !== Node.TEXT_NODE || !line.textContent.startsWith(text)) return false;
    const glyph = (index) => {
      const range = document.createRange();
      range.setStart(line, index);
      range.setEnd(line, index + 1);
      return range.getBoundingClientRect();
    };
    const number = glyph(0);
    const word = glyph(text.search(/[a-z]/i));
    return number.width > 0 && word.width > 0 && number.right <= word.left + 1 && number.top === word.top;
  }, prefix);
  const invoiceRow = dialog.getByRole("listitem").filter({ hasText: "Invoice or PO receipt" });
  const practiceRow = dialog.getByRole("listitem").filter({ hasText: "Practice" });
  rec("The reviewed practice job shows fifteen minutes per part", (await practiceRow.innerText()).includes("15 min each"));
  rec("The buyer reviews the full practice rate before import",
      (await practiceRow.innerText()).includes("15 min each · $0.006 each"));
  rec("The buyer sees 50 parts at five dollars each before import",
      (await invoiceRow.innerText()).includes("50 parts · $5.00 each"));
  await invoiceRow.scrollIntoViewIfNeeded();
  await view(p, "invoice-reviewed-390");
  const sendRows = dialog.getByRole("button", { name: "Import 3 rows" });
  for (const width of [1280, 320, 390]) {
    await noClip(p, width, width === 320 ? "rtl" : "ltr");
    const fits = await dialog.evaluate((panel) => [...panel.querySelectorAll("button, .val-row, select")].every(
      (node) => node.clientWidth === 0 || node.scrollWidth <= node.clientWidth + 1,
    ));
    rec("Actuals review fits " + width + "px", fits &&
        await invoiceRow.evaluate((row) => getComputedStyle(row).direction === "ltr"));
    if (width === 320) {
      const matched = dialog.getByRole("button", { name: "3 matched", exact: true });
      rec("The matched count stays before its label in a right-to-left layout", await numberFirst(matched, "3 matched"));
      await practiceRow.scrollIntoViewIfNeeded();
      await view(p, "invoice-reviewed-320");
    }
  }
  await view(p, "preview-390");
  let committed;
  await p.route("**/actuals/import", async (route) => {
    const reply = await route.fetch();
    committed = await reply.json();
    await route.abort("failed");
  }, { times: 1 });
  await sendRows.press("Enter");
  await dialog.getByText("The import result is unknown.", { exact: false }).first().waitFor();
  rec(
    "Lost reply follows a real three-row commit",
    committed?.imported === 3 && committed.test === 1 && committed.bought === 2 && committed.not_imported.length === 2,
  );
  await view(p, "unknown-reply-390");
  const replay = await clickFor(p, "Import 3 rows", "/actuals/import");
  await main.getByText("3 already present", { exact: false }).first().waitFor();
  rec(
    "Retry counts existing entries without duplicating the import",
    replay.imported === 0 && replay.replayed === 3 && replay.parts === 0 && replay.not_imported.length === 2,
  );
  await view(p, "replay-390");
  const after = await req(p, "ground-truth/calibration/summary");
  rec("Replayed examples and supplier amounts never calibrate", after.data.eligible === 2 && after.data.logged === 12);
  const accuracy = await req(p, "actuals/accuracy");
  const savedPractice = accuracy.data.rows.filter((row) => row.part_key === fx.micro);
  const expected = "$0.014 ÷ $0.006 − 1 = +133.3%";
  rec("Replay preserves a single excluded comparison below a cent",
      savedPractice.length === 1 && savedPractice[0].file_name === "Micro.step" && savedPractice[0].test &&
      savedPractice[0].hours?.actual === 0.25 && savedPractice[0].cost?.actual === 0.006 &&
      savedPractice[0].cost?.estimate === 0.014 && savedPractice[0].cost.error_pct === 133.33 &&
      savedPractice[0].cost.shown?.formula === expected);
  const micro = p.locator("#accuracy .val-t tbody tr").filter({ hasText: "Micro.step" });
  await micro.getByText("Excluded", { exact: true }).waitFor();
  const formula = micro.locator('td[data-k="Cost each"] small.num');
  rec("The comparison shows the original amounts and the matching percentage", await formula.textContent() === expected);
  for (const width of [1280, 320, 390]) {
    await noClip(p, width, width === 320 ? "rtl" : "ltr");
    await formula.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const fits = await formula.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return getComputedStyle(el).direction === "ltr" && el.scrollWidth <= el.clientWidth + 1 &&
        rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth;
    });
    rec("The practice comparison fits " + width + "px", fits);
    if (width === 320) {
      rec("The three in three-axis milling stays before the process name",
          await numberFirst(micro.locator("td").first().locator("small").first(), "3-axis"));
    }
    await view(p, "invoice-precision-" + width);
  }
  await p.goto("/app/many/report");
  const deferred = p.getByText("1 unverified supplier quote excluded", { exact: false });
  await deferred.first().scrollIntoViewIfNeeded();
  rec(
    "Report separates unverified invoices and quotes",
    (await deferred.first().innerText()).includes("1 unverified supplier invoice excluded"),
  );
  await view(p, "report-exclusions-390");
  await supplierReview(workspace, fx);
});

// Use the invoice's real saved record and signed-in owner. Only the failed read is injected.
async function supplierReview(workspace, fx) {
  const { p, rec, req, button, clickFor, noClip, view } = workspace;
  const record = "cost-decisions/" + fx.micro_id;
  const context = "part-context/" + fx.micro;
  const price = (usd_each) => req(p, context, "PUT", { buy_price: { usd_each } });
  const write = (extra) => req(p, record + "/disposition", "PUT", { disposition: "supplier", note: "Keep", ...extra });
  const approve = () => req(p, record + "/approve", "POST", {});
  const first = await price(0.004);
  const original = await write({ quantity: 50 });
  await p.goto("/app/parts/records/" + fx.micro_id);
  const panel = p.getByRole("complementary", { name: "The selected record" });
  const selected = panel.getByRole("radio", { name: "Keep buying from our supplier", checked: true });
  await selected.waitFor();
  for (const width of [1280, 320]) {
    await noClip(p, width, width === 320 ? "rtl" : "ltr");
    await assertApprovalQuantity(panel, 50, 100, () => view(p, "supplier-quantity-" + width));
    await selected.waitFor();
  }
  const restoredOrder = await req(p, record);
  rec(
    "Viewing 100 parts blocks approval until the buyer restores the 50-part supplier order",
    original.status === 200 && restoredOrder.status === 200 &&
      restoredOrder.data.disposition_updated_at === original.data.disposition_updated_at &&
      restoredOrder.data.approval_status === "unreviewed" && restoredOrder.data.disposition_basis?.quantity === 50 &&
      restoredOrder.data.disposition_note === "Keep" && (await panel.getByLabel("Outcome note", { exact: true }).inputValue()) === "Keep",
  );
  await noClip(p, 390);
  const signed = await approve();
  const changed = await price(0.05);
  const retry = await write({});
  const blocked = await approve();
  const old = retry.data?.disposition_basis;
  rec(
    "The supplier signature remains on the original $0.004 per part",
    [first, original, signed, changed, retry].every((r) => r.status === 200) &&
      signed.data.signoff?.by && !signed.data.signoff.stale && retry.data.approved_at === signed.data.approved_at &&
      old?.quantity === 50 && old.usd_each === 0.004 && old.price_source === "you" &&
      retry.data.signoff?.stale_reason === "supplier_basis_changed" &&
      blocked.status === 409 && blocked.data?.code === "supplier_basis_changed",
  );
  const history = await req(p, "cost-decisions?mesh_hash=" + fx.micro);
  const detail = await req(p, record);
  const saved = await req(p, record + "/export.json");
  const csv = await p.evaluate(async (path) => {
    const response = await fetch("/api/proxy/" + path + "/export.csv");
    return response.ok ? response.text() : "";
  }, record);
  rec(
    "A changed supplier price requires review in history and private exports",
    history.data?.cost_decisions?.some((d) => d.id === fx.micro_id && d.supplier_basis_changed && !d.is_stale) &&
      detail.data?.supplier_basis_changed && detail.data.signoff?.stale && detail.data.signoff.by === signed.data.signoff.by &&
      saved.data?.governance?.supplier_basis_changed && saved.data.governance.disposition_basis.usd_each === 0.004 &&
      csv.includes("Review the supplier price, source and quantity before relying on the saved decision."),
  );
  const report = async () => {
    await p.goto("/app/many/report");
    const result = await req(p, "actuals/report");
    const d = result.data?.decisions?.find((item) => item.cost_decision_id === fx.micro_id);
    const row = p.locator("tr").filter({ hasText: "Micro.step" }).filter({ hasText: "Keep" });
    const link = row.getByRole("link", { name: "Micro.step", exact: true });
    await link.waitFor();
    return { d, row, link, counts: result.data.signoffs };
  };
  const before = await report();
  const href = new URL(await before.link.getAttribute("href"), p.url());
  const stale = "Out of date: the supplier price, source or quantity changed";
  rec(
    "The pilot flags the old approval and opens its recorded quantity",
    before.d?.quantity === 50 && before.d.signoff?.stale_reason === "supplier_basis_changed" &&
      before.counts.out_of_date === 1 && (await before.row.textContent()).includes(stale) &&
      href.pathname === "/app/part/" + fx.micro && href.searchParams.get("record") === fx.micro_id &&
      href.searchParams.get("lens") === "decide" && href.searchParams.get("qty") === "50",
  );
  for (const width of [1280, 320]) {
    await noClip(p, width, width === 320 ? "rtl" : "ltr");
    await before.row.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await view(p, "supplier-report-" + width);
  }
  const read = (url) => url.pathname === "/api/proxy/" + context;
  const fail = (route) => route.fulfill({ status: 503, json: { detail: "Practice interruption" } });
  await p.route(read, fail);
  await before.link.click();
  const sheet = p.getByRole("complementary", { name: "The answer" });
  const supplier = sheet.getByRole("radio", { name: /^Keep buying from our supplier/ });
  const again = button(p, "Retry supplier price");
  await again.waitFor();
  await again.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await view(p, "supplier-retry-320");
  const unavailable = await supplier.isDisabled() && await button(sheet, "Record decision").isDisabled();
  await p.unroute(read, fail);
  const [fresh] = await Promise.all([
    p.waitForResponse((r) => read(new URL(r.url())) && r.request().method() === "GET"),
    again.click(),
  ]);
  await supplier.locator(".c.num").filter({ hasText: /^\$0\.05$/ }).waitFor();
  const prior = sheet.getByText("Prior approval", { exact: true });
  await prior.waitFor();
  rec(
    "A missing supplier read disables buying until a successful retry",
    unavailable && fresh.status() === 200 && await supplier.isEnabled() &&
      (await sheet.innerText()).includes("$0.004 each") && !(await button(sheet, "Sign off").count()) &&
      new URL(p.url()).searchParams.get("record") === fx.micro_id,
  );
  await noClip(p, 320);
  await supplier.click();
  await prior.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const separated = await prior.evaluate((title) => {
    const lines = [...title.parentElement.children];
    if (lines.length !== 3 || !lines[1].innerText.startsWith("Signed by ") ||
        !lines[2].innerText.includes("Review the supplier price")) return false;
    const boxes = lines.map((el) => el.getBoundingClientRect());
    return boxes.every((box, i) => box.height > 0 && box.width > 0 &&
      (i === 0 || box.top >= boxes[i - 1].bottom + 2));
  });
  // Specs stays mounted with its own quantity while the buyer reviews the decision.
  const activeQuantity = sheet.getByText("each at 50", { exact: true }).filter({ visible: true });
  rec(
    "The retry shows the recorded 50 parts and separates the prior signer from the next action",
    separated && (await activeQuantity.count()) === 1,
  );
  await view(p, "supplier-reprice-320");
  // A second writer changes the price after this buyer has seen the offer.
  const moved = await price(0.06);
  const refused = await clickFor(p, "Record decision", "/" + record + "/disposition", 409, "PUT");
  const warning = sheet.getByRole("alert").filter({ hasText: "Refresh the part and review the current price" });
  await warning.waitFor();
  const kept = await req(p, record);
  rec(
    "A different price between review and save leaves the old decision intact",
    moved.status === 200 && refused.code === "supplier_price_changed" &&
      kept.data?.disposition_basis?.usd_each === 0.004 && kept.data.approved_at === signed.data.approved_at &&
      kept.data.signoff?.stale && kept.data.disposition_updated_at === signed.data.disposition_updated_at &&
      await warning.isVisible(),
  );
  await warning.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await view(p, "supplier-conflict-320");
  // Restore the displayed offer. A matching submission should still succeed.
  const restored = await price(0.05);
  rec("The reviewed offer is available again", restored.status === 200);
  const revised = await clickFor(p, "Record decision", "/" + record + "/disposition", 200, "PUT");
  await button(sheet, "Sign off").waitFor();
  const replacement = "Keep the supplier for the first 50 parts";
  const changedNote = await write({ quantity: 50, note: replacement });
  const rejected = await clickFor(p, "Sign off", "/" + record + "/approve", 409);
  const outdated = sheet.getByRole("alert").filter({ hasText: "Refresh the record and review the latest version" });
  await outdated.waitFor();
  const unsigned = await req(p, record);
  const wasWarned = await outdated.isVisible();
  await outdated.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await view(p, "signoff-conflict-320");
  await p.reload();
  await button(sheet, "Sign off").waitFor();
  const note = sheet.getByLabel(/Why, and what would change it/);
  rec(
    "A change to the rationale blocks approval until the buyer reads it again",
    changedNote.status === 200 && rejected.code === "decision_changed" && wasWarned &&
      unsigned.data?.signoff === null && unsigned.data.approval_status === "unreviewed" &&
      unsigned.data.disposition_updated_at !== revised.disposition_updated_at &&
      unsigned.data.disposition_updated_at === changedNote.data.disposition_updated_at &&
      unsigned.data.disposition_note === replacement && (await note.inputValue()) === replacement,
  );
  const reviewNote = "50 parts at $0.05 each";
  await sheet.getByLabel("Note with the sign-off, optional", { exact: true }).fill(reviewNote);
  const approved = await clickFor(p, "Sign off", "/" + record + "/approve");
  await button(sheet, "Reopen sign-off").waitFor();
  rec(
    "The new supplier price needs its own decision and signature",
    revised.disposition_basis?.usd_each === 0.05 && revised.disposition_basis.quantity === 50 &&
      !revised.supplier_basis_changed && revised.approval_status === "unreviewed" && revised.signoff === null &&
      approved.approval_status === "approved" && approved.signoff?.by === signed.data.signoff.by &&
      !approved.signoff.stale && approved.disposition_basis.usd_each === 0.05 && !(await prior.count()),
  );
  await noClip(p, 1280);
  await sheet.locator(".signoff").evaluate((el) => el.scrollIntoView({ block: "center" }));
  await view(p, "supplier-signed-1280");
  const after = await report();
  rec(
    "The refreshed report retains the newly signed supplier decision",
    after.counts.out_of_date === 0 && after.d?.signoff?.by === approved.signoff.by &&
      approved.signoff.at && approved.signoff.at !== signed.data.signoff.at && approved.signoff.note === reviewNote &&
      after.d.signoff.at === approved.signoff.at && after.d.signoff.note === reviewNote &&
      (await after.row.textContent()).includes(reviewNote) &&
      !after.d.signoff.stale && !(await after.row.textContent()).includes("Out of date") &&
      (await after.row.textContent()).includes(approved.signoff.by),
  );

  await p.goto("/app/parts/records/" + fx.micro_id);
  const detailSheet = p.getByRole("complementary", { name: "The selected record" });
  await detailSheet.getByText("Saved supplier terms", { exact: true }).waitFor();
  const draft = detailSheet.getByLabel("Outcome note", { exact: true });
  const reason = "Compare a second source — قيد المراجعة · 共同工場";
  await draft.fill(reason);
  await p.route(read, fail);
  await detailSheet.getByRole("radio", { name: "Keep buying from our supplier" }).click();
  const review = detailSheet.getByRole("group", { name: "Review supplier terms" });
  const retryPrice = button(review, "Retry price");
  await retryPrice.waitFor();
  rec(
    "A failed review in Records cannot record an empty supplier price",
    (await review.innerText()).includes("Nothing has been recorded") &&
      !(await button(review, "Record supplier choice").count()) &&
      !(await button(review, "Record without price").count()),
  );
  await p.unroute(read, fail);
  await retryPrice.click();
  const confirm = button(review, "Record supplier choice");
  await confirm.waitFor();
  for (const width of [1280, 320]) {
    await noClip(p, width, width === 320 ? "rtl" : "ltr");
    await review.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await view(p, "supplier-record-" + width);
  }
  const terms = await review.innerText();
  await button(review, "Cancel").click();
  await review.waitFor({ state: "hidden" });
  const untouched = await req(p, record);
  rec(
    "Canceling a supplier review leaves the draft and the signed record intact",
    /\b50 parts\b/.test(terms) && terms.includes("$0.05 each · you entered it") &&
      (await draft.inputValue()) === reason && untouched.status === 200 &&
      untouched.data.disposition_note === replacement && untouched.data.approved_at === approved.approved_at &&
      untouched.data.disposition_updated_at === approved.disposition_updated_at &&
      untouched.data.signoff?.note === reviewNote && !untouched.data.signoff.stale,
  );
  await checkRecordLinks(workspace, detailSheet, fx.micro_id, reason);
}

async function checkRecordLinks(workspace, sheet, id, reason) {
  const { p, button, clickFor, req, rec, noClip, view } = workspace;
  const record = "cost-decisions/" + id;
  const selected = p.getByRole("region", { name: "Records by part" }).getByRole("button", { pressed: true });
  const shared = selected.getByText("Shared", { exact: true });
  const count = p.locator(".pagehead .pmeta > span").filter({ hasText: /^\d+ shared$/ });
  const before = Number.parseInt(await count.textContent(), 10);
  const opened = await p.evaluate(() => performance.timeOrigin);
  const off = sheet.getByText(/The last link was switched off\./);
  const url = sheet.getByRole("textbox", { name: "Link", exact: true });
  const open = sheet.locator('a[href*="/s/cost/"]');
  const copy = button(sheet, "Copy link");
  const frames = async (label, focus) => {
    await p.locator(".rc-toastwrap .toast").waitFor({ state: "hidden" });
    for (const width of label === "save-note" ? [320, 1280] : [1280, 320]) {
      await noClip(p, width, width === 320 ? "rtl" : "ltr");
      await focus.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await view(p, "supplier-link-" + label + "-" + width);
    }
  };
  const issued = new Set();
  for (const [action, change] of [
    ["Save note", "Saving a revised outcome note"],
    ["Reopen", "Reopening approval"],
    ["Withdraw", "Withdrawing a signed outcome"],
  ]) {
    if (action !== "Save note") await clickFor(p, "Approve", "/" + record + "/approve");
    await button(sheet, "Reopen").waitFor();
    await button(sheet, "Share").click();
    const dialog = p.getByRole("dialog", { name: "Share this part" });
    await button(dialog, "Create and copy").waitFor();
    await dialog.getByLabel("Quantity", { exact: true }).and(p.locator('[value="50"]')).waitFor();
    rec("CAD and prices start off for the 50-part link before " + action,
      (await dialog.getByRole("checkbox").count()) === 2 && !(await dialog.getByRole("checkbox", { checked: true }).count()));
    const link = await clickFor(p, "Create and copy", "/" + record + "/share");
    const made = p.getByRole("dialog", { name: "Link made" });
    await button(made, "Done").click();
    await made.waitFor({ state: "hidden" });
    await copy.waitFor();
    await shared.waitFor();
    const visible = await url.inputValue();
    rec("A fresh link appears on the signed record before " + action,
      liveRecordLink(link, visible, workspace.base) && !issued.has(link.share_url) &&
      link.share_shows.quantity === 50 && (await open.getAttribute("href")) === visible &&
      (await count.textContent()) === (before + 1) + " shared");
    issued.add(link.share_url);
    if (action === "Save note") await frames("active", copy);
    if (action === "Withdraw") await button(sheet, "Withdraw outcome").click();
    if (action === "Reopen") {
      await button(sheet, "Reopen").click();
      await sheet.getByRole("alertdialog", { name: "Reopen approval" }).waitFor();
    }
    const patch = action === "Reopen"
      ? await clickFor(p, action, "/" + record + "/approve", 200, "DELETE")
      : await clickFor(p, action, "/" + record + "/disposition", 200, "PUT");
    await off.waitFor();
    await button(sheet, "Share").waitFor();
    rec(change + " removes the link, copy controls and Shared marker before reload",
      (await p.evaluate(() => performance.timeOrigin)) === opened && await selected.isVisible() &&
      !(await shared.count()) && (await count.textContent()) === before + " shared" &&
      !(await url.count()) && !(await open.count()) && !(await copy.count()) && !(await button(sheet, "Switch off").count()));
    const detail = await req(p, record);
    const list = await req(p, "cost-decisions?limit=50");
    const row = list.data?.cost_decisions?.find(d => d.id === id);
    rec(change + " closes the same signed link in the reply, record and list",
      detail.status === 200 && list.status === 200 && retiredRecordLink(id, link, patch, detail.data, row) &&
      (action === "Withdraw" ? patch.user_disposition === null :
        patch.user_disposition === "supplier" && patch.disposition_note === reason && patch.disposition_basis?.quantity === 50));
    await frames(action.toLowerCase().replace(" ", "-"), off);
  }
}

// Use the packaged Fusion run for its actual line items. Saving a scenario stays in this tab.
async function workbenchReturn(workspace, fx, review) {
  const { p, req, rec, view, button, link, noClip, clickFor } = workspace;
  const record = "cost-decisions/" + fx.id;
  const signed = await req(p, record + "/approve", "POST", review);
  rec("The Fusion revision is approved for the return check",
    signed.status === 200 && signed.data?.approval_status === "approved" && signed.data.id === fx.id &&
      signed.data.signoff?.stale === false && signed.data.signoff.by_user_id === workspace.acc.id);
  const issued = await req(p, record + "/share", "POST", { quantity: 50, include_cad: false, include_cost: false });
  rec("The signed Fusion revision has a disposable 50-part link",
    issued.status === 200 && issued.data?.share_shows?.quantity === 50);
  await noClip(p, 1280);
  await p.goto("/app/part/" + fx.cad + "/cost?tab=lines&decision=" + fx.id + "&q=50");
  const tabs = p.getByRole("navigation", { name: "Cost breakdown" });
  const scenario = p.getByRole("button", { name: /^Recall / });
  await button(p, "Save as scenario").click();
  await scenario.waitFor();
  await link(tabs, "History").click();
  const current = p.getByRole("list", { name: "Saved decisions for this file" }).locator('a[aria-current="true"]');
  await current.getByText("Shared", { exact: true }).waitFor();
  const original = await scenario.innerText();
  rec("History shows the shared Fusion record and the session scenario",
    (await current.getAttribute("href")) === "/app/parts/records/" + fx.id && / at 50$/.test(original) &&
    await current.getByText("Approved", { exact: true }).isVisible());
  await current.scrollIntoViewIfNeeded();
  await view(p, "supplier-workbench-shared");
  await link(tabs, "Summary").click();
  const share = button(p.getByRole("complementary", { name: "The decision" }), "Share");
  await share.click();
  const active = p.getByRole("dialog", { name: "Share this decision" });
  rec("The workbench offers the existing link before reopening",
    liveRecordLink(issued.data, await active.getByRole("textbox").inputValue(), workspace.base));
  await view(p, "supplier-workbench-copy");
  await button(active, "Done").click();
  await active.waitFor({ state: "hidden" });
  const summary = p.url();
  const opened = await p.evaluate(() => performance.timeOrigin);
  await p.keyboard.press("Control+k");
  const palette = p.getByRole("dialog", { name: "Search and commands" });
  await palette.getByRole("combobox").fill(fx.id);
  await palette.getByRole("group", { name: "Cost records" }).getByRole("option")
    .filter({ hasText: "Cost record #" + fx.id.slice(-6) }).click();
  const sheet = p.getByRole("complementary", { name: "The selected record" });
  await button(sheet, "Copy link").waitFor();
  await button(sheet, "Reopen").click();
  await sheet.getByRole("alertdialog", { name: "Reopen approval" }).waitFor();
  const patch = await clickFor(p, "Reopen", "/" + record + "/approve", 200, "DELETE");
  await sheet.getByText(/The last link was switched off\./).waitFor();
  const saved = await req(p, record);
  rec("Reopening from search closes the link without replacing the tab",
    (await p.evaluate(() => performance.timeOrigin)) === opened && saved.status === 200 &&
    retiredRecordLink(fx.id, issued.data, patch, saved.data));

  await p.goBack();
  await p.waitForURL(summary);
  await share.click();
  const create = p.getByRole("dialog", { name: "Share this part" });
  await button(create, "Create and copy").waitFor();
  rec("After Back, Share offers creation and hides the retired link",
    await button(create, "Create and copy").isEnabled() && !(await active.count()) &&
    !(await button(p, "Copy link").count()) && !(await recordLinkMask(p).count()));
  await view(p, "supplier-workbench-create");
  await button(create, "Cancel").click();
  await link(tabs, "History").click();
  await current.getByText("Private", { exact: true }).waitFor();
  rec("The same tab keeps its scenario and shows the reopened record as private",
    (await p.evaluate(() => performance.timeOrigin)) === opened && (await scenario.innerText()) === original &&
    (await current.getAttribute("href")) === "/app/parts/records/" + fx.id &&
    await current.getByText("Unreviewed", { exact: true }).isVisible() && !(await current.getByText("Shared", { exact: true }).count()));
  await current.scrollIntoViewIfNeeded();
  await view(p, "supplier-workbench-private");
}
