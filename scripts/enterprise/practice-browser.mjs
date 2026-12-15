// A private launcher for synthetic workshops. No route is added to the deployed site.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { legacyStock } from "./worksheet-fixtures.mjs";
import { approvedUse } from "./approved-use.mjs";
import { checkWorkspace } from "./workspace-browser.mjs";

const headed = !!process.env.PRACTICE_MINUTES;
const minutes = Number(process.env.PRACTICE_MINUTES ?? 5);
assert(Number.isInteger(minutes) && minutes >= 2 && minutes <= 120);
process.env.LOCAL_PRACTICE = "1";
await checkWorkspace(
  async (workspace) => {
    const { p, team, base, rec, open, req, section, txt, by, link, button, view, clickFor } = workspace;
    const { approved } = await approvedUse(workspace);
    const start = new URL("/__practice", base).href;
    const use = "usages/" + approved.id;
    const guide = await readFile(new URL("./practice.html", import.meta.url), "utf8");
    const html = guide.replace("WORKSHEET_ROWS", () => legacyStock.replaceAll("&", "&amp;").replaceAll("<", "&lt;"));
    const deadline = Date.now() + minutes * 60000;
    let review;
    let end;
    const finished = new Promise((resolve) => {
      end = resolve;
    });
    const guideOnly = ({ page, frame }) => {
      assert(page === p && frame === p.mainFrame() && frame.url() === start, "Use the local practice guide");
    };
    await p.exposeBinding("practiceReview", async (source) => {
      guideOnly(source);
      if (!review || review.isClosed()) {
        review = await open(team.quality);
        await review.goto("/app/decisions?usage=" + approved.id);
        await button(review, "History").waitFor();
      }
      await review.bringToFront();
    });
    await p.exposeBinding("practiceEnd", (source) => {
      guideOnly(source);
      end();
    });
    p.on("close", end);
    p.on("framenavigated", (frame) => {
      if (frame === p.mainFrame() && frame.url() !== start) end();
    });
    await p.route(start, (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        headers: {
          "Cache-Control": "private, no-store",
          "Content-Security-Policy":
            "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'",
        },
        body: html.replace("END_TIMESTAMP", String(deadline)).replace("PART_USAGE", encodeURIComponent(approved.id)),
      }),
    );
    await p.goto(start);
    await button(p, "Quality review").waitFor();
    const timer = setTimeout(end, Math.max(0, deadline - Date.now()));
    try {
      if (headed && process.env.PRACTICE_CHECK !== "1") {
        await p.bringToFront();
        await finished;
        return;
      }
      rec(
        "A real local use is ready for the exercise",
        approved.design.part_number === "00017" && approved.design.revision === "B",
      );
      const launch = async (label) => {
        const [task] = await Promise.all([p.context().waitForEvent("page"), link(p, label).click()]);
        await task.waitForURL(
          (url) =>
            url.origin === new URL(base).origin &&
            (url.pathname === "/app/decisions" || url.pathname.startsWith("/app/decisions/")),
        );
        return task;
      };
      if (!headed) {
        for (const width of [1280, 390, 320]) {
          await p.setViewportSize({ width, height: 840 });
          const layout = await p.evaluate(() => ({
            fits: document.documentElement.scrollWidth <= innerWidth,
            actions: [...document.querySelectorAll("main :is(a,button):not([hidden])")].map(
              (el) => el.getBoundingClientRect().height,
            ),
          }));
          rec(
            "Guide at " + width + " fits four usable actions",
            layout.fits && layout.actions.length === 4 && layout.actions.every((h) => h >= 44),
          );
          await view(p, "practice-" + width, true);
        }
        await p.setViewportSize({ width: 1280, height: 840 });
      }
      await button(p, "End practice").focus();
      await p.keyboard.press("Enter");
      await button(p, "Keep practicing").waitFor();
      await p.keyboard.press("Escape");
      rec(
        "Cancel keeps practice open and restores keyboard focus",
        await button(p, "End practice").evaluate((el) => el === document.activeElement),
      );

      const stock = await launch("Spare parts");
      await txt(stock, "A one-piece shortage starts on day 10.").waitFor();
      const earlier = await clickFor(stock, "Move the receipt to day 9", "/planning/preview");
      rec(
        "Receiving a day earlier removes the shortage without adding a supplier price",
        earlier.report.sector.first_shortage === null && earlier.report.sector.simulated_delta_cents === null,
      );
      await stock.close();

      const tooling = await launch("Footwear tooling");
      const shift = await clickFor(tooling, "Test a 642-minute shift", "/planning/preview");
      rec(
        "The longer shift still leaves ten dollars and eighty cents over target",
        shift.report.sector.options[0].over_target_cents === 1080,
      );
      const price = await clickFor(tooling, "Try the $79.20 fee limit", "/planning/preview");
      rec(
        "Meeting the sample budget never authorizes release",
        price.report.sector.options[0].total_cents === 27000 && price.report.denied_actions.includes("release"),
      );
      await tooling.close();

      await button(p, "Quality review").click();
      await txt(p, "The quality reviewer’s window is open.").waitFor({ timeout: 12000 });
      rec("The reviewer has a separate browser session", review.context() !== p.context());
      await section(review, "Withdraw my review").click();
      await by(review, "Reason for review").fill("Practice inspection needs a new measurement.");
      await review.getByRole("checkbox", { name: /I checked the revision/ }).check();
      await clickFor(review, "Withdraw review", "/reviews");
      const owner = await launch("View as owner");
      await txt(owner, "Independent reviews").waitFor();
      const held = await req(owner, use);
      rec(
        "The owner no longer sees a supplier release link",
        (await link(owner, "Review supplier access").count()) === 0,
      );
      await view(owner, "practice-withdrawn");
      await owner.close();
      rec(
        "Withdrawing the review blocks the same part for its owner",
        !held.data.decision.release_ready &&
          held.data.decision.missing_seats.includes("quality") &&
          held.data.decision.id === approved.decision.id,
      );
      await review.context().close();

      await section(p, "Practice rows").click();
      const rows = await by(p, "Practice rows").inputValue();
      assert.equal(rows, legacyStock.replaceAll("\r\n", "\n"));
      const sheet = await launch("Spreadsheet");
      await button(sheet, "Check a spreadsheet").click();
      await sheet.getByLabel(/^Paste or edit rows/).fill(rows);
      await clickFor(sheet, "Check columns", "/imports/worksheets/columns");
      await sheet.getByText("Fictional sample").first().waitFor();
      await by(sheet, "Worksheet name").fill("Practice stock");
      await by(sheet, "Data as of").fill("2026-02-28");
      await clickFor(sheet, "Save worksheet check", "/imports/worksheets", 201);
      await txt(sheet, "Source lines").waitFor();
      rec("The checked worksheet shows its source lines in the disposable workshop", await txt(sheet, "Source lines").isVisible());
      await by(sheet, "Find a source value").fill("00007");
      await txt(sheet, "1 matching line").waitFor();
      await txt(sheet, "10 pieces short.").waitFor();
      const source = sheet.getByRole("article").filter({ has: txt(sheet, "00007") });
      rec(
        "Part 00007 is ten short after reservations",
        (await source.innerText()).includes(
          "1250 on hand − 260 reserved = 990 available. Demand 1000. 10 pieces short.",
        ),
      );
      await txt(sheet, "10 pieces short.").scrollIntoViewIfNeeded();
      await view(sheet, "practice-shortage");
      await sheet.close();
      await button(p, "End practice").click();
      await button(p, "Close and clear").click();
      await Promise.race([
        finished,
        p.waitForTimeout(5000).then(() => {
          throw Error("Practice did not close");
        }),
      ]);
      rec("End practice closes the exercise before the timer", Date.now() < deadline);
    } finally {
      clearTimeout(timer);
    }
  },
  { headed, practice: true },
);
