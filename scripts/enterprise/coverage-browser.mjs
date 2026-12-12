// One ordinary slotted desk block through the same upload, material selection
// and saved-quantity workflow as the Cost sheet. The workspace is loopback-only.
import { execFileSync } from "node:child_process";
import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(async ({ p, by, button, rec, view }) => {
  const block = execFileSync(
    process.env.PYTHON,
    ["-c", "from tests.test_mechanical_disconnects import _undercut_block; import sys; sys.stdout.buffer.write(_undercut_block().export(file_type='stl'))"],
    { cwd: "backend" },
  );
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

  await p.goto("/app/check");
  await by(p, "Choose a CAD file to check").setInputFiles({
    name: "Desk organizer — ケーブル受け — Ręczna kontrola — 铝制桌面收纳架.stl",
    mimeType: "model/stl", buffer: block,
  });
  await check(button(p, "Check it"));
  await lens(/^Specs/);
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
  rec("The cheaper casting needs machining", blank.unit_cost_usd < mill.unit_cost_usd &&
    !blank.route_complete && blank.missing_operations.includes("finish_machining"));
  const prices = await rank.innerText();
  rec("Incomplete routes stay outside finished prices",
    !/Investment casting|Sand casting|Forging/.test(prices) &&
    (await sheet.innerText()).includes("Cheapest at 10,000\n3-axis milling\n$37.43") &&
    (await p.locator(".cost-plot polyline").count()) === rows.filter((e) => e.route_complete).length);
  await omissions.focus();
  await p.keyboard.press("Enter");
  rec("Missing work is named without pricing the blank",
    (await coverage.innerText()).includes("Investment casting · A356 Aluminum · missing finish machining") &&
    !(await coverage.innerText()).includes("$15.86"));
  await view(p, "unfinished");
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
    p.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith("/recheck")),
    p.getByRole("button", { name: /^Price 25/ }).click(),
  ]);
  rec("Repricing uses the retained file", response.ok());
  const selected = button(quantity, "25");
  await selected.waitFor();
  await p.waitForURL((url) => url.searchParams.get("qty") === "25" && url.searchParams.has("record"));
  rec("Setup and inspection survive a quantity change",
    await selected.getAttribute("aria-pressed") === "true" && (await caption.innerText()).includes("$51.44"));
  rec("The stored recheck supersedes the upload",
    new URL(p.url()).searchParams.get("record") !== metal.saved.id && !(await button(quantity, "2,000").count()));
  await view(p, "repriced");
  await p.locator(".hud a").filter({ hasText: "History" }).click();
  await p.waitForURL((url) => url.pathname.endsWith("/history"));
  await p.goBack();
  await selected.waitFor();
  rec("Back from history keeps the new record over the cached upload",
    await selected.getAttribute("aria-pressed") === "true" && (await caption.innerText()).includes("$51.44"));
  await p.reload();
  await selected.waitFor();
  rec("Reopened price keeps the requested quantity",
    await selected.getAttribute("aria-pressed") === "true" && (await caption.innerText()).includes("$51.44"));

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
        !(await sheet.getByRole("link", { name: "Open the cost breakdown" }).count()));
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
