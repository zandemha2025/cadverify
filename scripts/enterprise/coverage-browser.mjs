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
  await p.reload();
  await selected.waitFor();
  rec("Reopened price keeps the requested quantity",
    await selected.getAttribute("aria-pressed") === "true" && (await caption.innerText()).includes("$51.44"));

  for (const width of [1280, 320]) {
    await p.setViewportSize({ width, height: width === 320 ? 790 : 920 });
    await assumptions.click();
    await assumptions.scrollIntoViewIfNeeded();
    rec(width + "px setup detail fits", await coverage.evaluate((el) =>
      document.documentElement.scrollWidth <= innerWidth && el.scrollWidth <= el.clientWidth + 1 &&
      [...el.querySelectorAll("summary,span")].every((item) => item.scrollWidth <= item.clientWidth + 1)));
    await view(p, "coverage-" + width);
    await assumptions.click();
  }
});
