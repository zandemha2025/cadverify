// Exercise the cost chart and decision screens with a new signed-in team on loopback only.
import fs from "node:fs";
import { createRequire } from "node:module";
import { checkWorkspace } from "./workspace-browser.mjs";
import { approvedUse } from "./approved-use.mjs";
import { visibleContrast, luminance } from "./visible-contrast.mjs";
const require = createRequire(new URL("../../frontend/package.json", import.meta.url));
const axe = require("axe-core");
await checkWorkspace(
  async (workspace) => {
    const { p, rec, view, zoom, dir, team, open, tube, by, button } = workspace;
    await p.goto("/app/check");
    await by(p, "Choose a CAD file to check").setInputFiles({
      name: "work-holding.stl",
      mimeType: "model/stl",
      buffer: workspace.tubeBytes,
    });
    await button(p, "Check it").click();
    await p
      .locator("section.prog")
      .getByRole("heading", { name: "Checked", exact: true })
      .waitFor({ timeout: 90000 });
    await button(p, "Open result").click();
    const report = [];
    function saveProof(data) {
      report.push(data);
      fs.writeFileSync(dir + "/inspection.json", JSON.stringify(report, null, 2));
    }
    async function check(page, key) {
      await page.evaluate(() => document.fonts.ready);
      if (!(await page.evaluate(() => !!window.axe))) await page.evaluate(axe.source);
      const result = await page.evaluate(async (key) => {
        const all = await window.axe.run(document, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
        });
        const issues = all.violations.map((v) => ({
          id: v.id,
          impact: v.impact,
          n: v.nodes.length,
          nodes: v.nodes.slice(0, 6).map((e) => ({ target: e.target, reason: e.failureSummary?.slice(0, 290) })),
        }));
        return {
          key,
          width: innerWidth,
          height: innerHeight,
          density: devicePixelRatio,
          clip: document.documentElement.scrollWidth - innerWidth,
          issues,
          passes: all.passes.length,
          manual: all.incomplete.map((v) => ({ id: v.id, targets: v.nodes.map((node) => node.target) })),
        };
      }, key);
      console.log(key, result.width, result.clip, result.issues.map((i) => i.id + "/" + i.n).join(" "));
      saveProof(result);
      if (result.density === 2 && page === p) {
        const captured = await checkScreenshot(page, key);
        rec(
          key + " captures the whole browser viewport",
          Math.abs(captured.width - result.width * result.density) <= 1 &&
            Math.abs(captured.height - result.height * result.density) <= 2,
        );
      } else await view(page, key);
      rec(
        key + " has no reported automated violations or horizontal overflow",
        result.passes > 10 && !result.issues.length && result.clip === 0,
      );
      return result;
    }
    async function gotoDesk(page, suffix) {
      await page.goto("/app/decisions" + suffix);
      await page.locator(".desk h1").first().waitFor({ timeout: 9500 });
      await page.locator(".desk-wait").first().waitFor({ state: "hidden" });
    }

    async function traverse(page, key) {
      const start = Date.now();
      await page.locator("a:visible").first().focus();
      await page.keyboard.press("Tab");
      const visited = [];
      for (let i = 0; i < 180; i++) {
        const state = await page.evaluate(async () => {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          const el = document.activeElement;
          if (!el || el === document.body) return null;
          const r = el.getBoundingClientRect();
          const x = (Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2;
          const y = (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2;
          const cover = document.elementFromPoint(x, y);
          const label = (
            el.getAttribute("aria-label") ||
            el.innerText ||
            el.getAttribute("name") ||
            el.title ||
            el.tagName
          )
            .trim()
            .replace(/\s+/g, " ")
            .slice(0, 62);
          return {
            i: [...document.querySelectorAll("a,button,select,input,summary,textarea,[tabindex]")].indexOf(el),
            label,
            tag: el.tagName,
            section: el.closest("main")?.className ?? null,
            visible:
              r.width > 0 &&
              r.height > 0 &&
              !el.closest("[inert],[aria-hidden=true]") &&
              el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
              el.matches(":focus-visible") &&
              el.contains(cover),
            top: Math.round(r.top),
            bottom: Math.round(r.bottom),
            occludedBy: el.contains(cover) ? undefined : (cover?.tagName ?? "-") + "." + cover?.className,
          };
        });
        if (!state) break;
        if (visited.length && state.i === 0 && !state.section) break;
        if (visited.some((prev) => state.i === prev.i && state.label === prev.label)) {
          visited.push({ ...state, repeated: true });
          break;
        }
        visited.push(state);
        if (!state.visible && visited.filter((item) => !item.visible).length === 1)
          await checkScreenshot(page, "focus-" + key);
        await page.keyboard.press("Tab");
      }
      const blocked = visited.filter((item) => !item.visible || item.repeated);
      const walked = visited.filter((item) => item.section);
      saveProof({ key, durationMs: Date.now() - start, tabs: visited.length, mainControls: walked.length, visited });
      if (blocked.length || walked.length < 5)
        console.log(key, "tab", walked.length, blocked.length, JSON.stringify(blocked.slice(0, 2)).slice(0, 380));
      if (key.startsWith("cost"))
        rec(
          key + " reaches every quantity, slider and cost lens",
          visited.filter((item) => item.label === "Quantity").length === 1 &&
            visited.some((item) => item.label === "10,000") &&
            visited.some((item) => item.label.includes("X-ray")) &&
            visited.some((item) => item.label.startsWith("Decision")),
        );
      rec(
        key + " keyboard visits the content and exits with visible focus",
        walked.length >= 5 && visited.length < 180 && !blocked.length,
      );
    }
    async function checkScreenshot(page, key) {
      const session = await page.context().newCDPSession(page);
      try {
        const { data } = await session.send("Page.captureScreenshot", { format: "png", fromSurface: true });
        const bytes = Buffer.from(data, "base64");
        fs.writeFileSync(dir + "/" + key + ".png", bytes);
        return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
      } finally {
        await session.detach();
      }
    }
    const nav = (page) => page.getByRole("navigation", { name: "Questions about this part" });
    const qty = (page) => page.getByRole("group", { name: "Quantity", exact: true });
    const slide = (page) => page.getByRole("slider", { name: "Quantity", exact: true });
    await nav(p).waitFor({ timeout: 12000 });
    await p.getByRole("note").first().waitFor({ timeout: 7000 });
    await nav(p).getByRole("button", { name: /^Cost/ }).click();
    async function layout(page, key, allVisible = false) {
      await slide(page).waitFor({ state: "visible", timeout: 5000 });
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
      );
      const data = await page.evaluate((allVisible) => {
        const rect = (e) => e.getBoundingClientRect();
        const controls = [...document.querySelectorAll('.pv [aria-label="Quantity"][role="group"] button')];
        const visible = controls.filter((el) => {
          const b = rect(el);
          return (
            b.bottom <= innerHeight &&
            b.top >= 0 &&
            b.width > 0 &&
            [0.2, 0.5, 0.8].every((t) =>
              el.contains(document.elementFromPoint(b.left + b.width * t, b.top + b.height / 2)),
            )
          );
        });
        const keyEls = [
          ".hud",
          ".ptools",
          ".obj",
          ".no3d",
          ".layer:not(.off)",
          ".nb-tip",
          ".nb-shopcard",
          ".dial",
          ".sheet",
        ];
        const areas = keyEls
          .map((s) => [s, document.querySelector(".pv " + s)])
          .filter(([, e]) => e && e.clientWidth > 0);
        const overlap = (a, b) =>
          Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1 &&
          Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1;
        const collisions = [];
        for (const [i, [name, el]] of areas.entries()) {
          const b = rect(el);
          for (const [other, item] of areas.slice(i + 1)) if (overlap(b, rect(item))) collisions.push([name, other]);
          if (
            b.left < -0.5 ||
            b.right > innerWidth + 0.5 ||
            (allVisible && (b.top < -0.5 || b.bottom > innerHeight + 0.5))
          )
            collisions.push([name, "outside"]);
        }
        const plot = document.querySelector('.pv [role="slider"][aria-label="Quantity"]').closest(".layer");
        const labels = [...plot.querySelectorAll("span.num:not(.seg)")];
        for (const [i, e] of labels.entries()) {
          const b = rect(e),
            box = rect(plot);
          if (b.left < box.left - 1 || b.right > box.right + 1 || b.bottom > box.bottom + 1 || b.top < box.top - 1)
            collisions.push([e.textContent, "outside chart"]);
          for (const n of labels.slice(i + 1))
            if (overlap(b, rect(n))) collisions.push([e.textContent, n.textContent]);
        }
        const clipped = [
          ...document.querySelectorAll(
            ".pv :is(.ptools,.hud,.dial,.nb-tip,.nb-shopcard,.layer:not(.off),.sheet) :is(.num,button,small,b,h1,h2)",
          ),
        ]
          .filter((el) => el.clientWidth > 0 && el.scrollWidth - el.clientWidth > 2)
          .map((el) => el.className + " " + el.innerText.slice(0, 27))
          .slice(0, 10);
        return {
          width: innerWidth,
          height: innerHeight,
          clip: document.documentElement.scrollWidth - innerWidth,
          controls: controls.length,
          hits: visible.length,
          collisions,
          clipped,
        };
      }, allVisible);
      saveProof({ key, ...data });
      if (data.collisions.length || data.clipped.length) console.log(key, JSON.stringify(data).slice(0, 440));
      rec(
        key + " chart, viewer, tools, tips, labels, dial and answer have room",
        !data.collisions.length && !data.clipped.length && data.clip <= 0,
      );
      if (allVisible)
        rec(
          key + " every quantity can be clicked with the drawer open",
          data.hits === data.controls && data.hits > 3,
        );
    }
    await check(p, "part");
    await layout(p, "desktop with tips", true);
    const samples = await visibleContrast(p);
    saveProof({ key: "gradient and panel text", samples });
    console.log(
      "visible",
      samples.length,
      samples
        .filter((s) => s.ratio < 4.5)
        .map((s) => s.label + "=" + s.ratio)
        .join(" / "),
    );
    const history = p.locator(".hud a").filter({ hasText: "History" });
    const underline = await history.evaluate((e) => getComputedStyle(e).textDecorationLine);
    rec("History has a non-color cue", underline.includes("underline"));
    rec(
      "At least 40 visible text samples meet 4.5 to 1 on the actual background",
      samples.length >= 40 && samples.every((s) => s.ratio >= 4.5),
    );
    const strokes = await p
      .locator(".cost-plot polyline")
      .evaluateAll((curves) => [...new Set(curves.map((c) => getComputedStyle(c).stroke))]);
    rec(
      "Process curves reach 3 to 1 against the white plot",
      strokes.length >= 2 && strokes.every((css) => 1.05 / (luminance(css.match(/\d+/g).map(Number)) + 0.05) >= 3),
    );
    const counts = qty(p).getByRole("button");
    const choices = await counts.allTextContents();
    const rows = (page) => page.locator(".pv .sheet .rank .mr");
    const number = (word) => Number(word.replaceAll(",", ""));
    async function confirmSelection(page, value, name) {
      const picked = rows(page).locator("xpath=self::*[@aria-pressed='true']");
      const route = await picked.locator("b").innerText(),
        amount = await picked.locator(".c").innerText();
      const spoken = await slide(page).getAttribute("aria-valuetext"),
        caption = await page.locator(".cost-caption b").innerText();
      rec(
        name + " syncs the slider, quantity and ranked estimate",
        Number(await slide(page).getAttribute("aria-valuenow")) === number(value) &&
          (await qty(page).getByRole("button", { name: value, exact: true, pressed: true }).count()) === 1 &&
          caption.includes(amount) &&
          caption.includes(route) &&
          spoken.includes(amount) &&
          spoken.includes(route) &&
          !spoken.includes("cheapest"),
      );
    }
    for (let i = 0; i < choices.length; i++) {
      await counts.nth(i).click({ timeout: 2500 });
      await confirmSelection(p, choices[i], "Quantity " + choices[i]);
    }
    await view(p, "cost-maximum");
    await layout(p, "largest quantity with tips", true);
    await button(p, "Skip tips").click();
    await p.locator(".nb-tip").waitFor({ state: "hidden" });
    await layout(p, "after skipping tips", true);
    await counts.nth(1).click();
    const prices = await rows(p).locator(".c").allTextContents();
    rec(
      "Price rows are sorted numerically",
      prices.length > 2 &&
        prices
          .map((t) => number(t.slice(1)))
          .every((v, i, all) => Number.isFinite(v) && (i === 0 || v >= all[i - 1])),
    );
    await rows(p).nth(1).click();
    await confirmSelection(p, choices[1], "Explicit higher-priced selection");
    const slider = slide(p);
    await slider.focus();
    for (const [k, v] of [
      ["End", choices.at(-1)],
      ["ArrowLeft", choices.at(-2)],
      ["Home", choices[0]],
      ["ArrowUp", choices[1]],
    ]) {
      await p.keyboard.press(k);
      await confirmSelection(p, v, "Keyboard " + k);
    }
    const box = await slider.boundingBox();
    await p.mouse.move(box.x + 2, box.y + box.height / 2);
    await p.mouse.down();
    await confirmSelection(p, choices[0], "Drag starts left");
    await p.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 8 });
    await p.mouse.up();
    await confirmSelection(p, choices.at(-1), "Drag finishes right");
    const units = p.getByRole("group", { name: "Length unit" });
    const before = await p.locator(".cost-caption b").innerText();
    await button(units, "in").click();
    const changed = await p.locator(".pv .hud").innerText();
    rec(
      "100 mm converts to 3.937 in while dollars stay in USD",
      /3\.937 × 3\.937 × 1\.575 in/.test(changed) &&
        changed.includes("in") &&
        before === (await p.locator(".cost-caption b").innerText()),
    );
    await view(p, "cost-inches");
    await button(units, "mm").click();
    saveProof(await zoom(2));
    await layout(p, "real browser 200%");
    await check(p, "part-zoom");

    await counts.first().click();
    await p.keyboard.press("Tab");
    rec("At 200% Tab reaches the next quantity", await counts.nth(1).evaluate((e) => document.activeElement === e));
    await p.keyboard.press("Enter");
    await confirmSelection(p, choices[1], "200% keyboard selection");
    await slider.focus();
    await p.keyboard.press("End");
    await confirmSelection(p, choices.at(-1), "200% slider");
    await check(p, "part-zoom-selection");
    const tree = await p.locator("main.pv").ariaSnapshot();
    rec(
      "Accessibility tree includes the active quantity, units and process",
      tree.includes('slider "Quantity"') &&
        tree.includes('group "Length unit"') &&
        tree.includes('button "10,000" [pressed]') &&
        tree.includes(await p.locator('.rank button[aria-pressed="true"] b').first().innerText()),
    );
    fs.writeFileSync(dir + "/accessibility-tree.txt", tree);
    await traverse(p, "cost-zoom-keyboard");
    saveProof(await zoom(1));
    await layout(p, "back to real size", true);
    const part = "/app/part/" + tube + "?lens=cost&tips=1";
    const tablet = await open(team.owner, 1280, 900);
    await tablet.goto(part);
    await nav(tablet).waitFor({ timeout: 8500 });
    await nav(tablet).getByRole("button", { name: /^Cost/ }).click();
    await traverse(tablet, "cost-keyboard");
    for (const width of [320, 390, 768, 901, 1024, 1280, 1440]) {
      await tablet.setViewportSize({ width, height: width <= 390 ? 770 : 900 });
      for (const dir of ["ltr", "rtl"]) {
        await tablet.locator("html").evaluate((el, dir) => (el.dir = dir), dir);
        const title = "plot-" + width + "-" + dir;
        await tablet.evaluate(() => window.scrollTo(0, 0));
        await check(tablet, title);
        await layout(tablet, title, width >= 1280);
        await qty(tablet).getByRole("button").last().click({ timeout: 3000 });
        await confirmSelection(tablet, choices.at(-1), title + " pointer selection");
        await qty(tablet).getByRole("button").first().click();
        await confirmSelection(tablet, choices[0], title + " return to first");
        const c = await nav(tablet).evaluate((el) => {
          const pill = el.querySelector(".ind").getBoundingClientRect(),
            picked = el.querySelector("button[aria-pressed=true]").getBoundingClientRect();
          return Math.abs(pill.left - picked.left);
        });
        rec(title + " highlight tracks the active lens", c < 2);
      }
    }
    await tablet.context().close();
    const desk = ["", "/planning", "/sourcing", "/quality", "/evidence", "/controls", "/imports"];
    async function sampleDesks(stage) {
      saveProof(await zoom(2));
      for (const suffix of desk) {
        await gotoDesk(p, suffix);
        const name = (suffix.slice(1) || "queue") + "-" + stage;
        console.log(name, (await p.locator(".desk h1").first().innerText()).slice(0, 79));
        if (suffix === "/quality")
          rec(
            name + " exposes a named record filter",
            await p.getByRole("group", { name: "Filter quality records" }).isVisible(),
          );
        await check(p, name + "-zoom");
        if (stage === "approved") await traverse(p, name + "-zoom");
      }
      saveProof(await zoom(1));
    }
    await sampleDesks("empty");
    await approvedUse(workspace);
    await sampleDesks("approved");
  },
  { desktopZoom: true },
);
