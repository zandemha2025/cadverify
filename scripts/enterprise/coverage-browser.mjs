// One ordinary slotted desk block through the same upload, material selection
// and saved-quantity workflow as the Cost sheet. The workspace is loopback-only.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { verifyProgramEconomics } from "../e2e/program-economics.mjs";
import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(async ({ p, by, button, rec, req, view }) => {
  const block = execFileSync(
    process.env.PYTHON,
    ["-c", "from tests.test_mechanical_disconnects import _undercut_block; import sys; sys.stdout.buffer.write(_undercut_block().export(file_type='stl'))"],
    { cwd: "backend" },
  );
  const hash = createHash("sha256").update(block).digest("hex");
  const path = "/app/part/" + hash;
  const recheck = "/api/proxy/parts/" + hash + "/recheck";
  const nav = p.getByRole("navigation", { name: "Questions about this part" });
  const lens = (name) => nav.getByRole("button", { name }).click();
  const quantity = p.getByRole("group", { name: "Quantity", exact: true });
  const coverage = p.getByRole("region", { name: "Operation coverage" });
  const assumptions = coverage.locator("summary").filter({ hasText: /3-axis milling/ });
  const omissions = coverage.locator("summary").filter({ hasText: /without a finished price/ });
  const caption = p.locator(".cost-caption b");
  const rank = p.locator(".pv .rank");
  const sheet = p.locator(".pv .sheet");

  async function check(submit) {
    const [response] = await Promise.all([
      p.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/proxy/validate/cost"),
      submit.click(),
    ]);
    const report = await response.json();
    rec(report.material_class + " has a cost record", response.ok() && report.saved?.id);
    await button(p, "Open result").click();
    return report;
  }

  async function recheckReport(tab, response) {
    const body = await response.json();
    return response.status() === 202 ? (await req(tab, "checks/" + body.check_id)).data.result : body;
  }

  // The original tab still owns the File. A separate tab can only use the saved part.
  async function storedSpecs(upload) {
    const tab = await p.context().newPage();
    const group = tab.getByRole("radiogroup", { name: "Material class" });
    const plastic = group.getByRole("radio", { name: /^Plastic/ });
    const automatic = group.getByRole("radio", { name: /^Automatic/ });
    const badge = tab.locator(".gh").filter({ hasText: "Material class" }).locator(".src");
    const posts = [];
    tab.on("request", request => {
      if (request.method() === "POST") posts.push(new URL(request.url()).pathname);
    });
    const isPlastic = (report, source) => report?.material_class === "polymer" &&
      report.assumptions.find(a => a.name === "material_class")?.provenance === source && report.estimates.length > 0;
    async function persisted(id, source) {
      const { status, data } = await req(tab, "cost-decisions/" + id);
      return status === 200 && data.id === id && data.mesh_hash === hash && isPlastic(data.result, source);
    }
    async function shown(id, user) {
      await group.waitFor();
      const tips = button(tab, "Skip tips");
      if (await tips.isVisible()) await tips.click();
      await group.scrollIntoViewIfNeeded();
      return new URL(tab.url()).searchParams.get("record") === id &&
        await plastic.isChecked() === user && await automatic.isChecked() !== user &&
        (await badge.innerText()) === (user ? "Yours" : "Default") &&
        (user || /Plastic/i.test(await automatic.innerText()));
    }
    async function change(prior, user) {
      await (user ? plastic : automatic).click();
      const [response] = await Promise.all([
        tab.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === recheck),
        button(tab, user ? "Re-check in plastic" : "Re-check automatically").click(),
      ]);
      const material = new URL(response.url()).searchParams.get("material_class");
      rec(user ? "Choosing Plastic requests the retained part" : "Automatic requests a fresh material decision",
        response.ok() && material === (user ? "polymer" : "auto") && !response.request().postDataBuffer()?.length);
      // The UI follows a queued job and updates ?record= only when its price arrives.
      await tab.waitForURL(url => url.pathname === path && url.searchParams.has("record") &&
        url.searchParams.get("record") !== prior, { timeout: 90_000 });
      const report = await recheckReport(tab, response);
      const id = report.saved?.id;
      const source = user ? "USER" : "DEFAULT";
      rec(user ? "Choosing Plastic records USER for the same class" : "Automatic restores DEFAULT in the saved record",
        id && id !== prior && report.recheck?.source === "kept" && report.recheck.mesh_hash === hash &&
        report.recheck.checks_used === 0 && report.recheck.basis.material_class === (user ? "request" : "automatic") &&
        isPlastic(report, source) && await persisted(id, source));
      await tab.reload();
      rec(user ? "Reopened Specs shows Plastic as Yours" : "Reopened Specs shows Automatic with Default Plastic",
        await shown(id, user));
      await view(tab, user ? "material-plastic" : "material-automatic");
      return id;
    }

    try {
      const first = upload.saved.id;
      await tab.goto(path + "?lens=use&record=" + first);
      rec("Stored Specs starts with automatic Plastic", isPlastic(upload, "DEFAULT") &&
        await persisted(first, "DEFAULT") && await shown(first, false));
      await view(tab, "material-default");
      const chosen = await change(first, true);
      await change(chosen, false);
      rec("Changing material leaves both saved choices intact", await persisted(first, "DEFAULT") && await persisted(chosen, "USER"));
      rec("Stored material changes send no new file", posts.filter(s => s === recheck).length === 2 &&
        !posts.some(s => /^\/api\/proxy\/(validate|uploads|checks)\b/.test(s)));
    } catch (error) {
      await view(tab, "material-failure").catch(() => {});
      throw error;
    } finally {
      await tab.close();
    }
  }

  async function checkProgram(record) {
    const name = "Desk rail — الجزء العلوي";
    const { status, data } = await req(p, "part-context/" + hash, "PUT", { program: name, annual_volume: 25 });
    const row = data?.portfolio_delta?.row;
    rec("Programs uses the same saved mill price at 25", status === 200 && row?.cost_decision?.id === record &&
      row.annualized_unit_cost?.qty === 25 && row.annualized_unit_cost?.usd === 51.4365 && row.annualized_cost_usd === 1285.91);
    const tab = await p.context().newPage();
    try {
      const checked = new Set();
      for (const width of [1440, 320]) {
        await tab.setViewportSize({ width, height: width === 320 ? 780 : 960 });
        const response = await tab.goto("/app/parts/programs");
        if (!response?.ok()) throw Error("Programs did not open: " + response?.status());
        const list = tab.getByRole("region", { name: "Programs", exact: true });
        const card = list.getByRole("button").filter({ hasText: name });
        await card.click();
        const sheet = tab.getByRole("complementary", { name: "Program", exact: true });
        await sheet.getByRole("heading", { name, exact: true }).waitFor();
        const part = sheet.locator(".mp").filter({ hasText: "Desk organizer" });
        verifyProgramEconomics({
          card: await card.locator(".c").innerText(),
          yearly: await sheet.locator(".fig").filter({ hasText: "Yearly cost" }).locator("b").innerText(),
          member: await part.locator(".yr").innerText(),
          basis: await part.locator("small").first().innerText(),
        });
        await part.scrollIntoViewIfNeeded();
        if (!await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)) {
          throw Error("Programs overflowed at " + width);
        }
        await view(tab, "programs-v4-" + width);
        checked.add(width);
      }
      rec("Programs keeps the price and yearly total at 320 and 1440", checked.has(320) && checked.has(1440));
    } catch (error) {
      await view(tab, "programs-failure").catch(() => {});
      throw error;
    } finally {
      await tab.close();
    }
  }

  async function compareSaved(aluminum, plastic) {
    const tab = await p.context().newPage();
    try {
      await tab.goto("/app/parts/compare?" + new URLSearchParams({ a: aluminum, b: plastic }));
      const lot = button(tab.getByRole("group", { name: "Quantity", exact: true }), "10,000");
      await lot.click();
      const first = tab.locator(".pair .side").first();
      const table = tab.getByRole("region", { name: "Cost of each process for A and B" });
      const casting = table.locator(".tr").filter({ hasText: "Investment casting" });
      const withheld = casting.locator(":scope > span").nth(1);
      await tab.getByRole("heading", { name: "Each process at 10,000" }).waitFor();
      rec("Compare ranks the finished mill route at 10,000",
        aluminum !== plastic && await tab.getByLabel("Record A", { exact: true }).inputValue() === aluminum &&
        await tab.getByLabel("Record B", { exact: true }).inputValue() === plastic &&
        await first.locator(".price").innerText() === "$37.4319" &&
        (await first.locator(".by").innerText()).includes("3-axis milling") &&
        (await table.locator(".tr.pick").filter({ hasText: "3-axis milling" }).innerText()).includes("$37.4319"));
      rec("Compare withholds the blank and its percentage change",
        await withheld.locator("b").innerText() === "No finished price" &&
        await casting.locator(".d").innerText() === "—" && !/\$15\.(8579|86)/.test(await table.innerText()));
      await casting.scrollIntoViewIfNeeded();
      await view(tab, "compare-finished");
      await tab.setViewportSize({ width: 320, height: 770 });
      await withheld.scrollIntoViewIfNeeded();
      rec("Compare keeps the missing price readable at 320",
        await withheld.evaluate((cell) => cell.scrollWidth <= cell.clientWidth + 1 &&
          document.documentElement.scrollWidth <= innerWidth && cell.getBoundingClientRect().right <= innerWidth));
      await view(tab, "compare-320");

      await tab.setViewportSize({ width: 1340, height: 890 });
      await tab.goto(path + "/cost?" + new URLSearchParams({ decision: aluminum, tab: "compare" }));
      const mill = button(tab, "Open 3-axis milling at 10,000 in the sheet");
      await mill.click();
      const detail = tab.getByRole("complementary", { name: "This cell, line by line" });
      await detail.getByRole("heading", { name: "3-axis milling at 10,000" }).waitFor();
      rec("Cost breakdown opens the mill and omits the unfinished casting",
        (await mill.innerText()).includes("$37.4319") &&
        await detail.locator(".fig").first().locator("b").innerText() === "$37.4319" &&
        !/Investment casting|\$15\.(8579|86)/.test(await tab.locator("table.ct").innerText()));
      await view(tab, "breakdown-finished");
    } catch (error) {
      await view(tab, "compare-failure").catch(() => {});
      throw error;
    } finally {
      await tab.close();
    }
  }

  await p.goto("/app/check");
  await by(p, "Choose a CAD file to check").setInputFiles({
    name: "Desk organizer — ケーブル受け — Ręczna kontrola — 铝制桌面收纳架.stl",
    mimeType: "model/stl", buffer: block,
  });
  const upload = await check(button(p, "Check it"));
  await lens(/^Specs/);
  await storedSpecs(upload);
  await p.getByRole("radio", { name: /^Aluminum/ }).click();
  const metal = await check(p.getByRole("button", { name: /^Re-check in aluminum/i }));
  await lens(/^Cost/);
  const tips = button(p, "Skip tips");
  if (await tips.isVisible()) await tips.click();
  await button(quantity, "10,000").click();
  const rows = metal.estimates.filter((e) => e.quantity === 10000);
  const mill = rows.find((e) => e.process === "cnc_3axis");
  const blank = rows.find((e) => e.process === "investment_casting");
  rec("Measured slot leads to two modeled setups", mill.operation_scope?.setup?.count === 2 &&
    mill.operation_scope.sources.setup_count === "inferred" && mill.qty_model.once_usd === 157.5);
  rec("The cheaper casting needs machining", blank.unit_cost_usd === 15.8579 && mill.unit_cost_usd === 37.4319 && blank.unit_cost_usd < mill.unit_cost_usd &&
    !blank.route_complete && blank.missing_operations.includes("finish_machining"));
  const prices = await rank.innerText();
  const summary = sheet.locator(".kv").filter({ hasText: "Cheapest at 10,000" });
  rec("Incomplete routes stay outside finished prices",
    !/Investment casting|Sand casting|Forging/.test(prices) &&
    await summary.locator(":scope > span").first().locator("small").innerText() === "3-axis milling · " + mill.material &&
    await summary.locator(":scope > b").first().innerText() === "$37.4319" &&
    (await p.locator(".cost-plot polyline").count()) === rows.filter((e) => e.route_complete).length);
  await omissions.focus();
  await p.keyboard.press("Enter");
  rec("Missing work is named without pricing the blank",
    (await coverage.innerText()).includes("Investment casting · A356 Aluminum · missing finish machining") &&
    !/\$15\.(8579|86)/.test(await coverage.innerText()));
  await view(p, "unfinished");
  await compareSaved(metal.saved.id, upload.saved.id);
  await omissions.click();
  await assumptions.click();
  const inputs = await coverage.innerText();
  rec("The shop can distinguish setup, inspection and programming",
    inputs.includes("45 min · reference") && inputs.includes("30 min · reference") &&
    inputs.includes("2 h · reference") && inputs.includes(mill.operation_scope.rate_sha256));
  await view(p, "setup");
  await assumptions.click();

  const other = p.getByLabel("Other quantity");
  await other.fill("25");
  const preview = await sheet.innerText();
  rec("Preview includes the entire one-time order cost",
    preview.includes("$51.44 each by 3-axis milling at 25") && preview.includes("$157.50 once for the order"));
  await view(p, "preview");
  const [response] = await Promise.all([
    p.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === recheck),
    p.getByRole("button", { name: /^Price 25/ }).click(),
  ]);
  rec("Repricing uses the retained file", response.ok() && !response.request().postDataBuffer()?.length);
  const selected = button(quantity, "25");
  await p.waitForURL((url) => url.pathname === path && url.searchParams.get("qty") === "25" && url.searchParams.has("record"),
    { timeout: 90_000 });
  const report = await recheckReport(p, response);
  const id = report.saved?.id;
  const mill25 = report.estimates.find(e => e.process === "cnc_3axis" && e.quantity === 25);
  const breakdown = sheet.getByRole("link", { name: "Open the cost breakdown", exact: true });
  async function showsReprice() {
    await selected.waitFor();
    const url = new URL(p.url());
    const target = new URL(await breakdown.getAttribute("href"), url);
    return url.pathname === path && url.searchParams.get("lens") === "cost" && url.searchParams.get("qty") === "25" &&
      url.searchParams.getAll("record").length === 1 && url.searchParams.get("record") === id &&
      target.origin === url.origin && target.pathname === path + "/cost" && target.searchParams.get("decision") === id &&
      target.searchParams.get("proc") === mill25.process && target.searchParams.get("material") === mill25.material &&
      target.searchParams.get("q") === "25" && await selected.getAttribute("aria-pressed") === "true" &&
      (await caption.innerText()).includes("3-axis milling · " + mill25.material + " · $51.4365 each");
  }
  rec("Setup and inspection survive a quantity change",
    mill25?.unit_cost_usd === 51.4365 && mill25.operation_scope?.setup?.count === 2 && await showsReprice());
  rec("The stored recheck supersedes the upload",
    !!id && id !== metal.saved.id && id !== upload.saved.id && report.recheck?.source === "kept" &&
    report.recheck.mesh_hash === hash && !(await button(quantity, "2,000").count()));
  await view(p, "repriced");
  await checkProgram(id);
  try {
    await p.locator(".hud").getByRole("link", { name: /^History/ }).click();
    await p.waitForURL(url => url.pathname === path + "/history");
    await p.getByRole("complementary", { name: "Decision history" }).waitFor();
    await p.goBack();
    rec("Back from history keeps the new record over the cached upload", await showsReprice());
    await view(p, "repriced-back");
    await p.reload();
    rec("Reopened price keeps the requested quantity", await showsReprice());
    await view(p, "repriced-reload");
  } catch (error) {
    await view(p, "repriced-navigation-failure").catch(() => {});
    throw error;
  }

  for (const width of [1280, 640, 390, 320]) {
    await p.setViewportSize({ width, height: width === 320 ? 790 : 920 });
    await p.locator("html").evaluate((el, width) => (el.style.fontSize = width === 640 ? "200%" : ""), width);
    await assumptions.click();
    await coverage.evaluate((el) => el.scrollIntoView({ block: "center" }));
    rec(width + "px setup detail fits", await coverage.evaluate((el) =>
      document.documentElement.scrollWidth <= innerWidth && el.scrollWidth <= el.clientWidth + 1 &&
      [...el.querySelectorAll("summary,span")].every((item) => item.scrollWidth <= item.clientWidth + 1)));
    await view(p, "coverage-" + width);
    await assumptions.click();
  }
  await button(quantity, "1").click();
  await assumptions.click();
  rec("One part still includes both setups", (await coverage.innerText()).includes("2 setups for 1 part."));
  await assumptions.click();
  await other.fill("1000000");
  const priceMillion = p.getByRole("button", { name: /^Price 1,000,000/ });
  await priceMillion.click();
  await button(quantity, "1,000,000").waitFor();
  await p.waitForURL((url) => url.searchParams.get("qty") === "1000000");
  rec("The maximum quantity reaches a fresh estimate",
    (await caption.innerText()).includes("3-axis milling") && await button(quantity, "1,000,000").getAttribute("aria-pressed") === "true");
  await caption.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await view(p, "million");

  // Stress only the browser's copy of this fixture after the live journey.
  // A damaged saved price can still carry an old completion flag.
  const record = new URL(p.url()).searchParams.get("record");
  for (const mode of ["one", "damaged", "empty"]) {
    await p.route("**/api/proxy/cost-decisions/" + record, async (route) => {
      const response = await route.fetch();
      const detail = await response.json();
      const cost = detail.result;
      cost.estimates = mode === "empty" ? [] : cost.estimates.filter((e) => e.process === "cnc_5axis");
      cost.decision = null;
      if (mode === "damaged") {
        for (const row of cost.estimates) {
          delete row.line_items.inspection;
          row.material = "EN AW-6061-T6 / AlMg1SiCu — 原材料検査証明書 — Werkstoffprüfbescheinigung";
        }
      }
      await route.fulfill({ response, json: detail });
    }, { times: 1 });
    await p.reload();
    await button(quantity, "1,000,000").waitFor();
    await p.locator("html").evaluate((el) => (el.dir = "rtl"));
    if (mode !== "empty") {
      rec(mode + " English method and count read in order under RTL", await coverage.evaluate((el) => getComputedStyle(el).direction === "ltr"));
    }
    if (mode === "one") {
      rec("An English method keeps its axis count under RTL",
        await rank.locator("button b").first().evaluate((el) => getComputedStyle(el).direction === "ltr"));
      rec("A single priced method has one setup",
        (await coverage.innerText()).includes("5-axis milling · 1 setup") && (await rank.getByRole("button").count()) === 1);
    } else {
      rec(mode + " rows do not point to a price breakdown",
        !(await breakdown.count()));
      rec(mode + " rows supply no total", (await rank.getByRole("button").count()) === 0 &&
        (await caption.innerText()).includes("No price") && !(await sheet.innerText()).includes("Cheapest at"));
      if (mode === "damaged") {
        await omissions.click();
        rec("A stale flag cannot price missing inspection",
          (await coverage.innerText()).includes("missing inspection") &&
          (await coverage.innerText()).includes("原材料検査証明書") &&
          await coverage.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      } else {
        rec("Empty results make no coverage claim", !(await coverage.count()));
      }
    }
    await sheet.getByText(mode === "one" ? /5-axis milling · 1 setup/ : /No finished prices/).first().scrollIntoViewIfNeeded();
    await view(p, mode + "-rtl");
  }
});
