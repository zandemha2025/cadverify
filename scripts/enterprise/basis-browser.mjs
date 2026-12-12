import { checkWorkspace } from "./workspace-browser.mjs";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

await checkWorkspace(
  async ({ p, rec, view, by, button, dir, noClip, zoom }) => {
    const bytes = execFileSync(
      process.env.PYTHON || "python3",
      [
        "-c",
        "import sys; from tests.cad_fixtures import as1_fixture_bytes; sys.stdout.buffer.write(as1_fixture_bytes())",
      ],
      { cwd: "backend", maxBuffer: 10_000_000 },
    );
    p.setDefaultTimeout(15_000);
    const run = (format) =>
      p.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname.endsWith("/validate/assembly") &&
          new URL(r.url()).searchParams.get("format") === format,
        { timeout: 150000 },
      );
    await p.goto("/app/check");
    await by(p, "Choose a CAD file to check").setInputFiles({
      name: "production.stp",
      mimeType: "application/step",
      buffer: bytes,
    });
    let proceed;
    const pending = new Promise((resolve) => (proceed = resolve));
    await p.route(
      /\/validate\/assembly\?format=json$/,
      async (route) => {
        await pending;
        await route.continue();
      },
      { times: 1 },
    );
    const reply = run("analysis");
    await button(p, "Check it").click();
    try {
      const material = p.getByRole("radio", { name: "Steel", exact: true });
      await material.click();
      rec(
        "The checker accepts a confirmed material during the upload",
        (await material.getAttribute("aria-checked")) === "true",
      );
      await view(p, "choice");
    } finally {
      proceed();
    }
    const res = await reply;
    const initial = (await res.json()).analysis;
    const main = p.getByRole("main", { name: "The assembly" });
    const sheet = main.getByLabel("The assembly, part by part", { exact: true });
    await sheet.getByText(/18 of 18 priced/).waitFor();
    await view(p, "original");
    writeFileSync(join(dir, "basis.json"), JSON.stringify(initial.cost_context));
    rec(
      "The analysis honors steel selected while the STEP probe was running",
      initial.cost_context.material_class === "steel",
    );

    const open = async () => {
      const header = sheet.locator("summary").filter({ hasText: "Pricing inputs" });
      if (!(await sheet.getByRole("form", { name: "Assembly pricing inputs" }).isVisible())) {
        await header.focus();
        await header.press("Enter");
      }
      return sheet.getByRole("form", { name: "Assembly pricing inputs" });
    };
    const form = await open();
    const material = form.getByRole("combobox", { name: "Material for made parts", exact: true });
    const region = form.getByRole("combobox", { name: "Cost region", exact: true });
    const builds = form.getByRole("textbox", { name: "Assemblies per year", exact: true });
    const submit = button(form, "Recalculate assembly");
    const picker = by(sheet, "Positioned part");
    const last = initial.per_part.filter((r) => r.name === "nut").at(-1);
    const price = (a) =>
      "$" +
      a.per_part
        .reduce(
          (total, row) =>
            total +
            (row.cots?.buy_price_usd ??
              row.should_cost.estimates.find((e) => e.process === row.should_cost.make_now_process).unit_cost_usd),
          0,
        )
        .toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    await picker.selectOption(last.id);
    rec(
      "The form starts from the returned material, region and counted quantity",
      (await material.inputValue()) === "steel" &&
        (await region.inputValue()) === "US" &&
        (await builds.inputValue()) === "",
    );
    const calls = [];
    p.on("request", (request) => {
      const url = new URL(request.url());
      if (request.method() === "POST" && url.pathname.endsWith("/validate/assembly"))
        calls.push(url.searchParams.toString());
    });
    await region.selectOption("SA");
    await material.selectOption("stainless");
    const msg = form.getByRole("alert");
    for (const bad of ["0", "9.5", "-3", "1e3", "10,000", "10000001", "مرحبا"]) {
      await builds.fill(bad);
      await submit.click();
      await msg.waitFor();
      rec(
        "Refused invalid lot " + bad,
        (await builds.getAttribute("aria-invalid")) === "true" &&
          (await builds.evaluate((el) => el === document.activeElement)),
      );
    }
    rec("Invalid lot edits never upload another file", calls.length === 0);
    await noClip(p, 320, "ltr");
    await msg.scrollIntoViewIfNeeded();
    await view(p, "invalid-320");
    await builds.fill("9");
    await noClip(p, 390, "rtl");
    await submit.scrollIntoViewIfNeeded();
    await view(p, "inputs-rtl");
    await noClip(p, 1280, "ltr");
    if (zoom) {
      await zoom(2);
      await form.scrollIntoViewIfNeeded();
      await view(p, "inputs-zoom");
      await zoom(1);
    }
    // A cached success from a different request must not become a new estimate.
    await p.route(
      /\/validate\/assembly\?format=analysis&/,
      (route) => route.fulfill({ json: { analysis: initial } }),
      { times: 1 },
    );
    await submit.click();
    await sheet.getByText(/did not confirm the requested pricing inputs/).waitFor();
    const withheld = await sheet.innerText();
    rec(
      "A response for the old lot cannot masquerade as a new estimate",
      !withheld.includes(price(initial)) &&
        !withheld.includes("Catalog purchase estimate") &&
        !withheld.includes("18 of 18 priced"),
    );
    await view(p, "mismatch");
    const [again] = await Promise.all([run("analysis"), button(sheet, "Retry analysis").click()]);
    const adjusted = (await again.json()).analysis;
    rec(
      "Retry uses the full submitted context and leaves the 3D file alone",
      calls.length === 2 &&
        calls[0] === calls[1] &&
        calls[0] === "format=analysis&material_class=stainless&region=SA&assemblies_per_year=9",
    );
    rec(
      "The server returns stainless in Saudi Arabia at nine builds",
      adjusted.cost_context.material_class === "stainless" &&
        adjusted.cost_context.region === "SA" &&
        adjusted.cost_context.assemblies_per_year === 9,
    );
    const counts = {};
    for (const row of adjusted.per_part) counts[row.design_id] = (counts[row.design_id] ?? 0) + 1;
    rec(
      "Every priced lot matches its group count multiplied by nine",
      adjusted.per_part.length === 18 &&
        adjusted.per_part.every((r) => r.should_cost?.cost_quantity === 9 * counts[r.design_id]),
    );
    await sheet.getByText(/18 of 18 priced/).waitFor();
    const after = await sheet.innerText();
    rec(
      "The selected occurrence stays on its original tree path",
      (await picker.inputValue()) === last.id && after.includes(last.tree_path),
    );
    rec(
      "The nut count is eight per build and seventy-two per year",
      after.includes("8 in this assembly") && after.includes("72 per year") && !after.includes("Sheet metal"),
    );
    rec(
      "A yearly lot changes the rates while the total is still per assembly",
      price(adjusted) !== price(initial) &&
        after.includes(price(adjusted)) &&
        !after.includes(price(initial)) &&
        after.includes("per assembly"),
    );
    await sheet.evaluate((el) => el.querySelector(".scroll").scrollTo(0, 0));
    await view(p, "recalculated");
    await sheet.getByText(/72 per year/).scrollIntoViewIfNeeded();
    await view(p, "yearly");
    await open();
    await builds.fill("");
    const [removed] = await Promise.all([run("analysis"), submit.click()]);
    const unit = (await removed.json()).analysis;
    await sheet.getByText(/18 of 18 priced/).waitFor();
    rec(
      "Clearing builds restores per-assembly quantities and keeps the region",
      unit.cost_context.assemblies_per_year === null &&
        unit.cost_context.region === "SA" &&
        unit.per_part.every((r) => r.should_cost?.cost_quantity === counts[r.design_id]) &&
        calls.length === 3 &&
        !calls[2].includes("assemblies_per_year"),
    );
    rec(
      "Per-build prices replace annual lot prices after reset",
      (await sheet.innerText()).includes(price(unit)) && !(await sheet.innerText()).includes("72 per year"),
    );
    await view(p, "reset");
    writeFileSync(
      join(dir, "costs.json"),
      JSON.stringify(
        {
          calls,
          results: [initial, adjusted, unit].map((a) => ({
            context: a.cost_context,
            perBuild: price(a),
            lots: a.per_part.map((r) => [r.id, r.design_id, r.quantity, r.should_cost?.cost_quantity]),
          })),
        },
        null,
        2,
      ),
    );
  },
  { desktopZoom: true },
);
