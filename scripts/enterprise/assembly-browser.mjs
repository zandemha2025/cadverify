import { checkWorkspace } from "./workspace-browser.mjs";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

await checkWorkspace(
  async ({ p, rec, view, by, button, dir, txt, noClip, zoom }) => {
    const bytes = execFileSync(
      process.env.PYTHON || "python3",
      [
        "-c",
        "import sys; from tests.cad_fixtures import as1_fixture_bytes; sys.stdout.buffer.write(as1_fixture_bytes())",
      ],
      { cwd: "backend", maxBuffer: 10_000_000 },
    );
    p.setDefaultTimeout(15_000);
    const read = (format) =>
      p.waitForResponse(
        (r) => r.request().method() === "POST" && r.url().endsWith("/validate/assembly?format=" + format) && r.ok(),
        { timeout: 135_000 },
      );
    await p.goto("/app/check");
    await by(p, "Choose a CAD file to check").setInputFiles({
      name: "as1-tu-203.stp",
      mimeType: "application/step",
      buffer: bytes,
    });
    const [probe, glb, result] = await Promise.all([
      read("json"),
      read("glb"),
      read("analysis"),
      button(p, "Check it").click(),
    ]);
    rec("A signed upload loads the product tree", probe.status() === 200);
    await glb.finished();
    const sizes = await glb.request().sizes();
    const bytes3d = Number(glb.headers()["x-assembly-glb-bytes"]);
    const type = glb.headers()["content-type"]?.split(";")[0];
    writeFileSync(
      join(dir, "mesh.json"),
      JSON.stringify({ bytes3d, type, sizes, parts: Number(glb.headers()["x-assembly-parts"]) }),
    );
    rec(
      "The positioned view returns a mesh",
      type === "model/gltf-binary" && bytes3d > 100_000 && sizes.responseBodySize > 100_000,
    );
    rec("Analysis completed for the uploaded file", result.status() === 200);
    const payload = await result.json();
    const { analysis, parts } = payload;
    const summary = analysis.analysis_summary;
    const block = analysis.interference;
    rec("All 18 occurrences have a result", parts.length === 18 && summary.parts_ok === 18);
    rec(
      "All 44 candidates were measured",
      block.pairs_checked === 44 &&
        block.candidate_pairs === 44 &&
        block.pairs_unresolved === 0 &&
        !block.deadline_reached &&
        !block.pairs_capped,
    );
    rec(
      "The STEP file yields 22 overlaps and ten seats",
      block.pairs.length === 32 &&
        block.pairs.filter((row) => row.overlap_volume_mm3 > 0).length === 22 &&
        block.pairs.filter((row) => row.type === "contact").length === 10,
    );
    const main = p.getByRole("main", { name: "The assembly" });
    const sheet = main.getByLabel("The assembly, part by part", { exact: true });
    await sheet
      .getByText(/costed|priced/)
      .first()
      .waitFor();
    writeFileSync(
      join(dir, "measurements.json"),
      JSON.stringify(
        {
          summary,
          block,
          pricing: analysis.per_part.map((x) => [
            x.id,
            x.name,
            x.design_id,
            x.quantity,
            x.cots?.buy_price_usd,
            x.should_cost?.estimates?.find((y) => y.process === x.should_cost.make_now_process)?.unit_cost_usd,
          ]),
        },
        null,
        2,
      ),
    );
    const name = "Positioned part";
    const picker = by(sheet, name);
    const list = sheet.getByRole("list", { name: "Measured pairs" });
    const flagged = sheet.getByRole("region", { name: "Positioned contacts and overlaps" });
    const total = analysis.per_part.reduce(
      (t, x) =>
        t +
        (x.cots?.buy_price_usd ??
          x.should_cost.estimates.find((e) => e.process === x.should_cost.make_now_process)?.unit_cost_usd ??
          NaN),
      0,
    );
    const expectedPrice = "$" + total.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    await txt(sheet, expectedPrice).first().waitFor();
    rec("The displayed total uses exactly one estimate per occurrence", expectedPrice !== "$NaN");
    rec("Every occurrence can be selected", (await picker.locator("option").count()) === 18);
    await sheet.getByText(/44 of 44 candidate pairs measured/).waitFor();
    rec(
      "Scan coverage and contact threshold are visible",
      (await sheet.innerText()).includes(block.contact_tolerance_mm + " mm"),
    );
    const plate = parts.find((x) => x.name === "plate");
    const first = parts.find((x) => x.name === "nut");
    const last = parts.filter((x) => x.name === "nut").at(-1);
    const inspect = async (id) => {
      await picker.selectOption(id);
      await flagged.getByRole("heading", { name: new RegExp("Neighbors of " + id + "\\b") }).waitFor();
    };
    const model = main.getByRole("img", { name: /assembly with the/ });
    const canvas = model.locator("canvas").first();
    const mask = async (part) => {
      await inspect(part.id);
      await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
      // The view may still show the previous occurrence while WebGL draws.
      // Compare successive frames of the actual canvas, independent of the DOM label.
      const until = Date.now() + 8_000;
      let prior;
      for (;;) {
        const frame = await canvas.screenshot();
        const mark = await p.evaluate(async (encoded) => {
          const pixels = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
          const bitmap = await createImageBitmap(new Blob([pixels], { type: "image/png" }));
          const canvas = document.createElement("canvas");
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(bitmap, 0, 0);
          const rgba = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
          let x = 0,
            y = 0,
            count = 0;
          for (let i = 0; i < rgba.length; i += 4) {
            if (rgba[i + 2] - rgba[i] > 45 && rgba[i + 2] - rgba[i + 1] > 20) {
              count++;
              x += (i / 4) % bitmap.width;
              y += Math.floor(i / 4 / bitmap.width);
            }
          }
          bitmap.close();
          return { pixels: count, x: count ? x / count : null, y: count ? y / count : null };
        }, frame.toString("base64"));
        writeFileSync(join(dir, "render-" + part.id + ".png"), frame);
        if (
          Date.now() > until ||
          (mark.pixels > 12 &&
            prior &&
            Math.abs(prior.pixels - mark.pixels) < 5 &&
            Math.hypot(prior.x - mark.x, prior.y - mark.y) < 0.5)
        )
          return mark;
        prior = mark;
      }
    };
    await inspect(plate.id);
    const links = list.getByRole("button");
    rec("The plate exposes all fourteen neighbors", (await links.count()) === 14);
    await main
      .getByRole("img", { name: /plate at part-/ })
      .locator("canvas")
      .first()
      .waitFor();
    await sheet.evaluate((el) => {
      el.querySelector(".scroll").scrollTop = 0;
    });
    await view(p, "positioned");
    await links.nth(11).scrollIntoViewIfNeeded();
    await view(p, "pairs");
    const target = (await links.last().locator("small").innerText()).trim();
    await links.last().click();
    await p.waitForFunction(
      (key) => document.querySelector('select[aria-label="Positioned part"]')?.value === key,
      target,
    );
    rec(
      "A neighbor beyond the old eight-row cutoff becomes the selected part",
      (await picker.inputValue()) === target,
    );
    await p.waitForFunction(() => document.activeElement?.tagName === "H3");
    rec("Focus follows the neighbor change");
    await picker.selectOption(plate.id);
    await picker.focus();
    await picker.press("n");
    await p.waitForFunction(
      (key) => document.querySelector('select[aria-label="Positioned part"]')?.value === key,
      first.id,
    );
    rec("Keyboard selection reaches a different part", (await picker.inputValue()) === first.id);
    const numbers = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 5 });
    let visited = 0;
    for (const part of parts) {
      await inspect(part.id);
      const related = block.pairs.filter((row) => row.part_a.id === part.id || row.part_b.id === part.id);
      const rows = await links.evaluateAll((els) =>
        els.map((el) => [el.querySelector("small").innerText, el.querySelector("strong").innerText]),
      );
      rec(
        "Correct path and accessible canvas description for " + part.id,
        (await sheet.locator(".mono[aria-live]").innerText()).trim() === part.tree_path &&
          (await main.getByRole("img", { name: new RegExp(" at " + part.id + " highlighted") }).count()) === 1,
      );
      const expected = related.map((row) => [
        row.part_a.id === part.id ? row.part_b.id : row.part_a.id,
        row.type === "contact"
          ? numbers.format(row.min_gap_mm) + " mm gap"
          : numbers.format(row.overlap_volume_mm3) + " mm³",
      ]);
      rec("Every measured neighbor and unit for " + part.id, JSON.stringify(rows) === JSON.stringify(expected));
      visited += rows.length;
    }
    rec("Each of 32 joints is reachable from both sides", visited === 64);
    const front = await mask(first);
    const draws = await canvas.evaluateHandle((node) => {
      const gl = node.getContext("webgl2");
      let count = 0;
      const original = { drawArrays: gl.drawArrays, drawElements: gl.drawElements };
      for (const [name, draw] of Object.entries(original)) {
        gl[name] = (...args) => {
          count++;
          return draw.apply(gl, args);
        };
      }
      return async () => {
        const selectionDraws = count;
        for (let frame = 0; frame < 5; frame++) await new Promise(requestAnimationFrame);
        Object.assign(gl, original);
        return { selectionDraws, idleDraws: count - selectionDraws };
      };
    });
    const back = await mask(last);
    const activity = await draws.evaluate((finish) => finish());
    await draws.dispose();
    writeFileSync(join(dir, "selection.json"), JSON.stringify({ front, back, activity }));
    rec(
      "The assembly redraws on selection and stops drawing at rest",
      activity.selectionDraws > 0 && activity.idleDraws === 0,
    );
    rec(
      "Selecting another nut moves the highlight on the rendered 3D model",
      front.pixels > 12 && back.pixels > 12 && Math.hypot(front.x - back.x, front.y - back.y) > 5,
    );
    await inspect(last.id);
    rec(
      "A catalog nut does not propose a sheet metal route",
      !(await sheet.innerText()).toLowerCase().includes("sheet metal") &&
        (await sheet.innerText()).includes("Catalog purchase estimate"),
    );
    rec(
      "The final nut shows its own tree path",
      first.tree_path !== last.tree_path && (await sheet.innerText()).includes(last.tree_path),
    );
    const xray = button(p, "X-ray");
    await xray.click();
    rec(
      "X-ray preserves the selected nut",
      (await xray.getAttribute("aria-pressed")) === "true" && (await picker.inputValue()) === last.id,
    );
    await xray.click();
    const fit = async (mode) => {
      const bad = await main.evaluate((el) =>
        [
          ...el.querySelectorAll(
            "h1,.hud,.fig,.mr,.gh,.kv b,.tag,.position-label,li button,li strong,.position-picker,select,.mono[aria-live],h3",
          ),
        ]
          .filter(
            (node) =>
              node.clientWidth > 0 &&
              (node.scrollWidth > node.clientWidth + 1 ||
                node.getBoundingClientRect().right > innerWidth + 1 ||
                node.getBoundingClientRect().left < -1),
          )
          .map((node) => node.tagName + "." + node.className),
      );
      if (bad.length) console.log("clipping", mode, bad.slice(0, 8));
      rec(mode + " keeps file names, part quantities and measurements in view", !bad.length);
    };
    await fit("Desktop");
    if (zoom) {
      await zoom(2);
      await picker.scrollIntoViewIfNeeded();
      await fit("200% zoom");
      await view(p, "zoom");
      await zoom(1);
    }
    for (const [width, dir] of [
      [390, "ltr"],
      [320, "ltr"],
      [390, "rtl"],
      [900, "ltr"],
      [1024, "ltr"],
    ]) {
      await noClip(p, width, dir);
      await picker.scrollIntoViewIfNeeded();
      await fit(width + " " + dir);
      if (width === 320) {
        const top = await p.evaluate(() =>
          [...document.querySelectorAll(".bar .brand,.bar .btn.go,.bar .bell,.bar .av")].map(
            (e) => e.getBoundingClientRect().top,
          ),
        );
        rec(
          "The account control stays on the first row at 320 pixels",
          top.length === 4 && Math.max(...top) - Math.min(...top) < 12,
        );
      }
      if (width < 400) {
        await links.first().scrollIntoViewIfNeeded();
        await view(p, "contact-" + width + "-" + dir);
        await p.evaluate(() => scrollTo(0, 0));
        await view(p, "stage-" + width + "-" + dir);
      }
    }
    await noClip(p, 1280, "ltr");
    // One fault injection after the genuine signed analysis. The next response
    // models an open solid plus a deadline before another position was priced.
    const partial = structuredClone(payload);
    const scan = partial.analysis.interference;
    scan.pairs_checked = 0;
    scan.pairs_unresolved = 1;
    scan.deadline_reached = true;
    scan.pairs = [];
    const clipped = partial.analysis.per_part.find((row) => row.id === last.id);
    partial.analysis.per_part = partial.analysis.per_part.filter((row) => row.id !== last.id);
    partial.analysis.not_analyzed.push({
      id: last.id,
      name: last.name,
      tree_path: last.tree_path,
      design_id: clipped.design_id,
      reason: "Assembly time limit reached",
    });
    const rejected = partial.analysis.per_part.find((row) => row.id === first.id);
    rejected.should_cost = { status: "GEOMETRY_INVALID", reason: "The solid is open. Repair it before pricing." };
    Object.assign(partial.analysis.analysis_summary, {
      parts_ok: 17,
      parts_analyzed: 17,
      parts_not_analyzed: 1,
      interference_pairs: 0,
    });
    await p.route(/\/validate\/assembly\?format=analysis$/, (route) => route.fulfill({ json: partial }), {
      times: 1,
    });
    await p.goto("/app/check");
    await p.reload();
    await by(p, "Choose a CAD file to check")
      .first()
      .setInputFiles({ name: "limited.stp", mimeType: "application/step", buffer: bytes });
    await button(p, "Check it").click();
    await sheet.getByText(/16 of 18 priced/).waitFor({ timeout: 90000 });
    await inspect(last.id);
    const text = await sheet.innerText();
    rec(
      "A simulated incomplete scan explicitly warns about the time limit",
      text.includes("Incomplete scan") && text.includes("time limit reached") && text.includes("1 unresolved pair"),
    );
    rec(
      "An unpriced repeat makes the sum pending",
      !text.includes(expectedPrice) && text.includes("Pending") && text.includes("2 unpriced"),
    );
    rec(
      "The missing repeat cannot borrow its sibling's catalog price",
      text.includes("Assembly time limit reached") && !text.includes("Catalog purchase estimate"),
    );
    rec(
      "An empty partial scan makes no clearance claim",
      text.includes("Clearance is unconfirmed") && text.includes("No pairs reported"),
    );
    await view(p, "incomplete");
    await inspect(first.id);
    const refused = await sheet.innerText();
    rec(
      "A rejected solid cannot use a matching catalog estimate",
      refused.includes(rejected.should_cost.reason) &&
        !refused.includes("Catalog purchase estimate") &&
        !refused.includes("Passes DFM"),
    );
    await flagged.scrollIntoViewIfNeeded();
    await view(p, "invalid");
    // Exercise the earlier workspace on the same signed tenant.
    await p.goto("/verify");
    const sections = p.getByRole("navigation", { name: "Verify workspace sections", exact: true });
    await sections.getByRole("button", { name: "Start here", exact: true }).click();
    const welcome = p.getByRole("dialog", { name: "What do you want ScaleCAD to help you do?", exact: true });
    await welcome.waitFor();
    await p.keyboard.press("Escape");
    await welcome.waitFor({ state: "hidden" });
    await by(p, "Upload a CAD part to verify (STL, STEP or IGES)").setInputFiles({
      name: "as1-tu-203.stp",
      mimeType: "application/step",
      buffer: bytes,
    });
    await p.getByText(/44 of 44 candidate pairs measured/).waitFor({ timeout: 120000 });
    const classic = p.getByRole("region", { name: "Positioned contacts and overlaps" });
    await classic.getByRole("heading", { name: /Neighbors of/ }).waitFor();
    const previous = await classic.getByRole("heading").innerText();
    const next = classic.getByRole("button").last();
    const neighbor = (await next.locator("small").innerText()).trim();
    await next.click();
    await classic.getByRole("heading", { name: new RegExp("Neighbors of " + neighbor + "\\b") }).waitFor();
    rec(
      "The earlier workspace also opens a measured neighbor",
      previous !== (await classic.getByRole("heading").innerText()),
    );
    await classic.scrollIntoViewIfNeeded();
    await view(p, "earlier");
    await p.getByTestId("assembly-part-row").filter({ hasText: /\brod\b/i }).first().click();
    const review = p.getByRole("region", { name: "Process review" });
    await review.locator("summary").filter({ hasText: "What this estimate includes" }).click();
    const record = await review.innerText();
    const pricedRod = analysis.per_part.find((row) => row.name === "rod").should_cost.route_review;
    rec(
      "The earlier workspace shows the same priced rod and rate card",
      record.includes(pricedRod.rate_sha256) && record.includes(pricedRod.grade) &&
        record.includes(pricedRod.verdict === "pass" ? "Process checks passed" : "Review required") &&
        !record.includes("Passes DFM"),
    );
    await review.scrollIntoViewIfNeeded();
    await view(p, "earlier-process");
  },
  { desktopZoom: true },
);
