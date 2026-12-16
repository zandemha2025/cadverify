import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { checkWorkspace } from "./workspace-browser.mjs";
import { legacyPairs, legacyStock } from "./worksheet-fixtures.mjs";

const bytes = (s) => createHash("sha256").update(s).digest("hex");
await checkWorkspace(
  async ({ p, button, link, section, by, txt, rec, view, clickFor, noClip, open, team, req }) => {
    p.setDefaultTimeout(8000);
    const url = "/app/decisions/imports";
    const act = async (name) => button(p, name).click();
    const wait = async (text) => p.getByText(text).first().waitFor();
    const load = async (content) =>
      p
        .getByLabel("Choose spreadsheet export")
        .setInputFiles({ name: "月次.csv", mimeType: "text/csv", buffer: Buffer.from(content) });
    const map = async () => clickFor(p, "Check columns", "/imports/worksheets/columns");
    const save = async () => {
      const result = await clickFor(p, "Save worksheet check", "/imports/worksheets", 201);
      await txt(p, "Source lines").waitFor();
      return result.id;
    };
    async function download(control, expectedName) {
      const [file] = await Promise.all([p.waitForEvent("download"), control.click()]);
      if (expectedName && file.suggestedFilename() !== expectedName) throw Error("Unexpected template filename");
      return readFile(await file.path());
    }
    async function checkTemplate(kind, header, row) {
      const title = kind === "stock" ? "Stock" : "Pairs";
      const narrow = kind === "stock" ? 320 : 390;
      await p.getByRole("combobox", { name: "Calculation" }).selectOption(kind);
      await noClip(p, narrow, "rtl");
      await view(p, "template-" + kind + "-" + narrow, true);
      await noClip(p, 1280);
      const csv = await download(link(p, "Download CSV template"), kind + "-template.csv");
      rec(title + " CSV template downloads with only six headers", csv.equals(Buffer.from(header)));
      rec(
        title + " template leaves the worksheet empty without sample actions",
        !(await button(p, "Use sample data").count()) &&
          !(await link(p, "Download sample").count()) &&
          !(await p.getByLabel(/^Paste or edit rows/).inputValue()) &&
          (await button(p, "Check columns").isDisabled()),
      );
      await load(csv);
      await wait("File bytes preserved");
      await clickFor(p, "Check columns", "/imports/worksheets/columns", 422);
      await wait("at least one data row");
      rec(title + " headers alone cannot save a worksheet", !(await button(p, "Save worksheet check").count()));
      await act("Clear worksheet");
      const filled = csv.toString() + row;
      await load(filled);
      await wait("File bytes preserved");
      const columns = await map();
      await by(p, "Worksheet name").fill(title + " from template");
      await by(p, "Data as of").fill("2026-02-28");
      const id = await save();
      await wait("Unverified worksheet");
      const { evidence, training } = (await req(p, "imports/worksheets/" + id)).data;
      const [first] = evidence.rows;
      rec(
        title + " template maps all six columns and saves only the supplied row",
        columns.records === 1 && Object.keys(columns.mapping).length === 6 &&
          evidence.policy.kind === kind && evidence.policy.sample === false && training === false &&
          evidence.file_sha256 === bytes(filled) && evidence.rows.length === 1 &&
          (kind === "stock"
            ? first.values.item === "00007" && first.result.gap === 10
            : first.values.size === "038" && first.result.starts === 67),
      );
      await act("Import history");
      await act("Check a spreadsheet");
    }
    await p.goto(url);
    await txt(p, "Working from a spreadsheet?").waitFor();
    rec("The import introduction offers no sample", !(await p.getByText(/Try a sample/i).count()));
    await act("Check a spreadsheet");
    rec("An empty check never uploads", await button(p, "Check columns").isDisabled());
    await view(p, "empty");
    await checkTemplate("stock", "Part number,Site,On hand,Reserved,Demand,Unit\r\n", "00007,東,1250,260,1000,PCS\r\n");
    await checkTemplate("pairs", "Style,Site,Size,Good pairs,Yield %,Unit\r\n", "RUN-01,شرق,038,60,90%,PAIR\r\n");
    await load(legacyStock);
    await wait("Fictional sample");
    rec(
      "A legacy stock download preserves a leading zero",
      (await p.getByLabel(/^Paste or edit rows/).inputValue()).includes("00007"),
    );
    rec("The legacy download is still labeled after upload", await p.getByText("Fictional sample").first().isVisible());
    await act("Clear worksheet");
    const header = "\ufeffفبراير 2026\r\n SKU ;Warehouse;Qty on Hand;Reserved;My demand;UOM;Comment\r\n";
    const first = " 00007;A;1.250;260;1000;PCS;ignored-value\r\n";
    const rest = Array.from({ length: 21 }, (_, i) => String(i + 10000) + ";大阪;050;1;3;EA;unused\r\n").join(
      "",
    );
    const content = header + first + rest;
    await load(content.replace("260", ""));
    await wait("File bytes preserved");
    rec(
      "Semicolon detected before sending",
      (await p.getByRole("combobox", { name: "Separator" }).inputValue()) === "semicolon",
    );
    await p.getByLabel(/^Header line/).fill("2");
    const suggestion = await map();
    rec("Custom header needs manual confirmation", !suggestion.mapping.demand && suggestion.records === 22);
    await p.getByRole("combobox", { name: "Additional demand" }).selectOption("My demand");
    await p.getByRole("combobox", { name: "Number format" }).selectOption("comma");
    await by(p, "Worksheet name").fill("فبراير · " + "測定".repeat(62));
    await by(p, "Data as of").fill("2026-02-28");
    await noClip(p, 320, "rtl");
    await noClip(p, 390);
    await noClip(p, 1280);
    await txt(p, "Check the columns").evaluate((el) => el.scrollIntoView({ block: "start" }));
    await view(p, "mapping");
    const rejected = await save();
    await wait("No overall result");
    await p.getByRole("combobox", { name: "Show lines" }).selectOption("errors");
    await wait("Check reserved");
    await txt(p, "1 matching line").waitFor();
    rec(
      "Empty reservation blocks the result and keeps the original line",
      await p.getByRole("heading", { name: /Line 3 · 00007/ }).isVisible(),
    );
    await p
      .getByText(/Check reserved/)
      .first()
      .scrollIntoViewIfNeeded();
    await view(p, "held");
    await act("Check a corrected file");
    await load(content);
    await wait("File bytes preserved");
    await map();
    rec(
      "Correction retains custom mapping and numeric policy",
      (await p.getByRole("combobox", { name: "Additional demand" }).inputValue()) === "My demand" &&
        (await p.getByRole("combobox", { name: "Number format" }).inputValue()) === "comma",
    );
    await by(p, "Worksheet name").fill("February corrected");
    const corrected = await save();
    await wait("Stock shortages on 1 of 22 lines");
    await wait("10 pieces short.");
    await view(p, "short");
    await p.getByText("10 pieces short.").scrollIntoViewIfNeeded();
    await view(p, "gap");
    await act("Next lines");
    await wait("Line 24");
    await act("Previous lines");
    await p.getByRole("combobox", { name: "Show lines" }).selectOption("short");
    await txt(p, "1 matching line").waitFor();
    await by(p, "Find a source value").fill("00007");
    await section(p, "Source values and row hash").click();
    await wait("1.250");
    await section(p, "Sources and offline checks").click();
    const file = await download(button(p, "Download evidence"));
    const data = JSON.parse(file);
    rec(
      "Evidence digest on screen matches downloaded bytes",
      await p.getByText("Evidence SHA-256 · " + bytes(file)).isVisible(),
    );
    rec(
      "Corrected source bytes and earlier proof are traceable",
      data.file_sha256 === bytes(content) &&
        data.policy.previous === rejected &&
        data.policy.previous_sha256.length === 64,
    );
    rec(
      "No ignored values, false orders or supplier requirement",
      !file.toString().includes("ignored-value") && !(await button(p, "Publish snapshot").count()),
    );
    await noClip(p, 320, "rtl");
    await view(p, "details-320");
    await noClip(p, 1280);
    await view(p, "details");
    await p
      .getByText(/Evidence SHA-256/)
      .first()
      .scrollIntoViewIfNeeded();
    await view(p, "evidence");
    await act("Previous worksheet");
    await wait("Historical result");
    await act("Open correction");
    await wait("Stock shortages on 1 of 22 lines");
    await p.reload();
    await p
      .getByRole("article")
      .filter({ hasText: "February corrected" })
      .getByRole("button", { name: /Review Worksheet/ })
      .click();
    await wait("Stock shortages on 1 of 22 lines");
    rec("Corrected result survives a fresh history load", corrected !== rejected);
    await act("Import history");
    await act("Check a spreadsheet");
    await load("Item,Stock,Demand\n0007,10,15");
    await map();
    await by(p, "Worksheet name").fill("Minimal");
    await by(p, "Data as of").fill("2026-02-28");
    await by(p, "Single site").fill("本社");
    rec(
      "Unconfirmed units cannot be silently added",
      !(await p.locator("form").evaluate((f) => f.checkValidity())),
    );
    await p.getByRole("checkbox", { name: /All rows count/ }).check();
    await p.getByRole("checkbox", { name: /no further reservations/ }).check();
    const minimal = await save();
    await wait("5 pieces short.");
    await wait("Stock shortages on 1 of 1 line.");
    await txt(p, "1 matching line").waitFor();
    rec("One-line files retain a singular count and the actual shortage",
      await txt(p, "1 matching line").isVisible() && await p.getByText("5 pieces short.").first().isVisible());
    const { evidence } = (await req(p, "imports/worksheets/" + minimal)).data;
    const [line] = evidence.rows;
    rec("Three-column file plus explicit assumptions produces a traceable gap",
      evidence.rows.length === 1 && evidence.policy.unit_confirmed && evidence.policy.reservations_excluded &&
        line.values.item === "0007" && line.values.site === "本社" && line.result.gap === 5);
    await act("Import history");
    await act("Check a spreadsheet");
    await p.getByRole("combobox", { name: "Calculation" }).selectOption("pairs");
    await load(legacyPairs);
    await wait("Fictional sample");
    await map();
    await by(p, "Worksheet name").fill("Practice pairs");
    await by(p, "Data as of").fill("2026-02-28");
    await p.getByLabel(/^Available starts/).fill("201");
    await save();
    await wait("180 usable pairs require 201 starts.");
    await wait("Fictional sample");
    await view(p, "pairs");
    await act("Check a corrected file");
    const lower =
      "Style\tLocation\tSize\tGood pairs\tYield %\tUnit\r\nRUN-01\tEast\t038\t60\t80%\tPAIR\r\nRUN-01\tEast\t040\t120\t80%\tPAIR\r\n";
    await load(lower);
    await wait("File bytes preserved");
    await map();
    await save();
    await wait("The shared limit of 201 is short by 24 starts.");
    const revision = JSON.parse(await download(button(p, "Download evidence")));
    rec(
      "Lower yield recalculates capacity and preserves sample status",
      revision.summary.starts === 225 && revision.policy.sample,
    );
    await view(p, "pairs-lower");
    await act("Import history");
    await act("Check a spreadsheet");
    await load("sku,sku,units\nabc,def,pcs");
    await clickFor(p, "Check columns", "/imports/worksheets/columns", 422);
    await wait("Repeated column names");
    await view(p, "bad-header");
    await act("Clear worksheet");
    await load(Buffer.from([0xff, 0xfe]));
    await wait("Unable to read UTF-8");
    rec("Invalid UTF-8 never resubmits the prior file", await button(p, "Check columns").isDisabled());
    const viewer = await open(team.viewer);
    await viewer.goto(url);
    await txt(viewer, "Administrator access required").waitFor();
    rec("Viewing user cannot inspect the worksheet", !(await button(viewer, "Check a spreadsheet").count()));
  },
);
