// Run only against workspace_lab's loopback fixture. Ordinary exports below are generated test data too.
import { checkWorkspace } from "./workspace-browser.mjs";
import { attachExport, uploadPracticeExport } from "./imports-fixture-browser.mjs";
import { legacyStock } from "./worksheet-fixtures.mjs";

const previewOnly = process.env.EXPECT_PRACTICE_PREVIEW_ONLY === "1";

await checkWorkspace(
  async ({ p, team, open, rec, button, txt, clickFor, req, view, zoom, noClip, captureViewport }) => {
    const path = "/app/decisions/imports";
    const has = (page, text) => page.getByText(text).first().waitFor();
    const enter = async (target) => {
      await target.focus();
      await target.press("Enter");
    };
    const press = (name) => enter(button(p, name));
    const box = (name) => p.getByRole("textbox", { name });
    const history = (page, label) => page.getByRole("article").filter({ hasText: label });
    const center = (locator) => locator.first().evaluate((node) => node.scrollIntoView({ block: "center" }));
    const preview = async () => {
      const draft = await clickFor(p, "Preview import", "/imports/preview", 201);
      await has(p, "Practice quotes only.");
      return draft;
    };
    const read = async (record) => (await req(p, "imports/" + record.id)).data;
    const publish = (record) => req(p, "imports/" + record.id + "/publish", "POST", { digest: record.digest });
    await p.goto(path);
    await txt(p, "No imports yet").waitFor();
    await press("Check a spreadsheet");
    await box(/Paste or edit rows/).fill(legacyStock);
    await has(p, "Fictional sample.");
    const stock = await box(/Paste or edit rows/).inputValue();
    rec("Keyboard starts a marked stock exercise from an empty history", stock.includes("ScaleCAD practice only"));
    await clickFor(p, "Check columns", "/imports/worksheets/columns");
    await box("Worksheet name").fill("Practice stock");
    await p.getByLabel("Data as of", { exact: true }).fill("2026-02-28");
    const sheet = await clickFor(p, "Save worksheet check", "/imports/worksheets", 201);
    await txt(p, "Source lines").waitFor();
    const saved = (await req(p, "imports/worksheets/" + sheet.id)).data;
    rec("Practice worksheet retains its evidence label", saved.training && saved.evidence.policy.sample);
    await view(p, "worksheet");
    await press("Import history");
    await history(p, "Practice stock").getByText(/Fictional sample/).waitFor();

    // A practice upload cannot replace an existing non-practice record.
    const seeded = await req(p, "imports/worksheets", "POST", {
      content: "SKU,Warehouse,Qty on Hand,Reserved,Required,UOM\nABC,BR-01,10,1,2,EA\n",
      label: "Inventory check",
      kind: "stock",
      header: 1,
      delimiter: "comma",
      numbers: "plain",
      as_of: "2026-02-28",
      mapping: { item: "SKU", site: "Warehouse", on_hand: "Qty on Hand", reserved: "Reserved", demand: "Required", unit: "UOM" },
    });
    rec("A separate ordinary worksheet saves", seeded.status === 201);
    await press("Refresh history");
    await enter(history(p, "Inventory check").getByRole("button"));
    await press("Check a corrected file");
    await box(/Paste or edit rows/).fill(stock);
    await has(p, "A sample cannot replace your worksheet");
    rec("Sample cannot supersede an ordinary worksheet", await button(p, "Check columns").isDisabled());
    await view(p, "mixed");
    await press("Clear worksheet");
    await box(/Paste or edit rows/).fill(stock.replace("ScaleCAD practice only", "ScaleCAD_Practice-Only"));
    await has(p, "A sample cannot replace your worksheet");
    rec("A normalized practice marker also blocks an ordinary correction", await button(p, "Check columns").isDisabled());
    await press("Clear worksheet");
    await box(/Paste or edit rows/).fill("SKU,Required\nA,2");
    rec("Clearing restores ordinary corrections", await button(p, "Check columns").isEnabled());
    await press("Clear worksheet");
    await press("Back to history");

    await press("New import");
    const sample = await uploadPracticeExport({ p, req, rec }, "sourcing");
    const rows = JSON.parse(sample.content);
    rec("Each example quote carries a practice marker", sample.training && rows.every((r) => r["ScaleCAD practice only"] === "Yes"));
    for (const row of rows) delete row["ScaleCAD practice only"];
    const replacement = JSON.stringify(rows);
    const cursor = "عرض تجريبي · " + "仕入証明".repeat(18);
    await box(/Cursor/).fill(cursor);
    await box("File contents").fill(replacement);
    await view(p, "example");
    const draft = await preview();
    rec("Edited practice quotes cannot authorize an award", draft.training && !draft.active &&
      draft.summary.award_authorized === false && draft.summary.offers.map((o) => o.total).join() === "97.50,105.00");
    const first = p.getByRole("listitem").filter({ hasText: "offer-001" }).first();
    await has(p, "Quote file control totals");
    const terms = await first.locator("dl > div").allInnerTexts();
    rec("File control amount excludes each offer’s separate lot and tooling charges",
      draft.totals_by_currency_unit[0].amount === "152.50" &&
      ["Quantity 10", "Unit price 7.25", "Lot charge 25", "Tooling 0", "Total 97.50"].every(
        (value) => terms.some((term) => term.replace(/\s+/g, " ") === value),
      ));
    await press("Edit and preview again");
    await p.getByLabel(/^Choose file/).setInputFiles({
      name: "changed.json",
      mimeType: "application/json",
      buffer: Buffer.from(replacement),
    });
    await has(p, "changed.json");
    const replay = await preview();
    rec("Replacing the file and retrying preserves practice provenance and identity",
      replay.training && replay.digest === draft.digest && replay.id === draft.id && replay.cursor === cursor);
    const { before, after } = await zoom(2);
    rec("Reconciliation fits native 200% zoom", after.width <= 640 &&
      (await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)));
    const warning = p.getByText("Practice quotes only.", { exact: false }).first();
    await center(warning);
    const visible = await warning.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return box.y >= 0 && box.bottom <= innerHeight && box.x >= 0 && box.right <= innerWidth &&
        !!top && element.contains(top);
    });
    const frame = await captureViewport(p, "zoom");
    rec("The full zoomed viewport shows the practice quotation warning", visible &&
      frame.width === before.width && frame.height === before.height);
    await zoom(1);
    await center(p.getByText("Practice quotes only.", { exact: false }));
    await view(p, "quotes");

    // Stage a separate file while the organization has no active source.
    const ownFile = await p.context().newPage();
    await ownFile.goto(path);
    await button(ownFile, "New import").click();
    await attachExport(ownFile, {
      source: "sap",
      as_of: sample.as_of,
      cursor: "buyer-export-1",
      expected_rows: 1,
      complete: true,
      allowed_sites: ["BR-01"],
      format: "csv",
      content: "kind,source_key,revision,event_time,site_id,part_id,description\nproduct,abc,1,2020-01-01T00:00:00Z,BR-01,ABC,Inventory item\n",
    });
    rec("An ordinary file shows no practice warning", !(await ownFile.getByText(/marked as fictional/).count()));
    const ordinary = await clickFor(ownFile, "Preview import", "/imports/preview", 201);
    await has(ownFile, "Reconciliation");
    rec("A practice preview leaves ordinary publication available", !ordinary.training && ordinary.publishable);
    await ownFile.close();
    const second = await open(team.deputy, 390, 844);
    await second.goto(path);
    const ordinaryCard = history(second, "buyer-export-1");
    const fictionalCard = history(second, cursor);
    await fictionalCard.getByText(/Fictional sample/).waitFor();
    rec("A fresh history labels only fictional records",
      (await second.getByRole("article").count()) === 4 &&
      (await second.getByRole("article").filter({ hasText: "Fictional sample" }).count()) === 2 &&
      !(await ordinaryCard.getByText(/Fictional sample/).count()));
    await noClip(second, 320, "rtl");
    await view(second, "history-rtl", true);
    await noClip(second, 1440);
    await view(second, "history");
    const issue = "Keep fictional and ordinary sources separate";
    if (previewOnly) {
      await has(p, "Fictional examples are preview only");
      rec("Outside the sandbox both UI and API reject practice publication",
        !draft.publishable && !(await button(p, "Publish snapshot").count()) && (await publish(draft)).status === 409);
      await view(p, "preview-only", true);
      rec("Ordinary publication still works", (await publish(ordinary)).status === 200 && (await read(ordinary)).active);
      await enter(fictionalCard.getByRole("button"));
      await has(second, "Fictional examples are preview only");
      rec("A second administrator also sees the preview restriction", !(await button(second, "Publish snapshot").count()));
    } else {
      await enter(ordinaryCard.getByRole("button"));
      await second.getByRole("checkbox", { name: /I checked the source/ }).check();
      rec("Other administrator has a reviewed ordinary file open", await button(second, "Publish snapshot").isEnabled());
      rec("Only the local sandbox can publish examples", draft.publishable);
      await p.getByRole("checkbox", { name: /I checked the source/ }).check();
      let applied;
      await p.route("**/" + draft.id + "/publish**", async (route) => {
        const actual = await route.fetch();
        applied = await actual.json();
        await route.fulfill({ status: 504, json: { detail: "Test timeout." } });
      }, { times: 1 });
      await press("Publish snapshot");
      await has(p, "The server did not confirm this change");
      rec("A lost reply hides publication until read-back", applied?.active && applied.training &&
        applied.external_writes === 0 && !(await button(p, "Publish snapshot").count()));
      await center(p.getByText(/The server did not confirm/));
      await view(p, "lost-reply");
      await press("Refresh snapshot");
      await txt(p, "Current").first().waitFor();
      const current = await read(draft);
      rec("Refresh recovers the exact active practice snapshot", current.active && current.training &&
        current.snapshot_hash === applied.snapshot_hash && current.external_writes === 0);
      await clickFor(second, "Publish snapshot", "/" + ordinary.id + "/publish", 409);
      await has(second, "Select Refresh snapshot");
      rec("A stale ordinary preview cannot mix with a committed exercise", !(await button(second, "Publish snapshot").count()));
      await view(second, "stale");
      await enter(button(second, "Refresh snapshot"));
      await has(second, issue);
      const blocked = await read(ordinary);
      rec("Fresh read-back blocks mixing and preserves the ordinary file", !blocked.publishable && !blocked.active && !blocked.training);
    }
    await noClip(second, 390, "rtl");
    await view(second, "restriction-mobile", true);
    await noClip(second, 768);
    await noClip(second, 1280);
    const historyAfter = (await req(p, "imports")).data.imports;
    rec("Exactly one active source survives the two publication attempts",
      historyAfter.filter((item) => item.active).length === 1 &&
      historyAfter.find((item) => item.active).id === (previewOnly ? ordinary : draft).id);
  },
  { desktopZoom: true },
);
