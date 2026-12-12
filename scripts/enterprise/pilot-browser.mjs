import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { approvedUse } from "./approved-use.mjs";
import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(
  async (workspace) => {
    const { p, tube, team, open, rec, req, button, txt, section, clickFor, view, noClip, by } = workspace;
    const { approved } = await approvedUse(workspace);
    const base = "/app/decisions/planning";
    const path = (saved) => "planning/scenarios/" + saved.id;
    p.setDefaultTimeout(16000);
    const roles = [
      ["engineering", "engineering"],
      ["quality", "quality"],
      ["purchasing", "sourcing"],
    ];
    async function makePart(pairs = false) {
      const result = await req(p, "usages", "POST", {
        command_id: crypto.randomUUID(),
        expected_version: 0,
        mesh_hash: tube,
        design: {
          source: "Pilot examples",
          part_number: pairs ? "PAIR-01" : "000018",
          revision: "B",
          iteration: "1",
          representation: "stl",
          units: "mm",
          lifecycle: "released",
          evidence: "Practice drawing B",
        },
        program: "Practice",
        site: pairs ? "Y" : "SITE-A",
        occurrence: pairs ? "Pair" : "A",
        variant: "Regular",
        duty: pairs ? "Dimensional inspection" : "label holder",
        requirements: {
          quantity: pairs ? 180 : 10,
          process: pairs ? "inspection_fixture" : "cnc_3axis",
          material: "aluminum",
          grade: "6061",
        },
      });
      rec(
        "Controlled part retains independent scope",
        result.status === 201 && result.data.id !== approved.id,
      );
      const usage = result.data;
      for (const [name] of roles) {
        for (const action of ["read", name]) {
          const grant = await req(p, "usages/" + usage.id + "/grants", "POST", {
            command_id: crypto.randomUUID(),
            expected_version: 1,
            user_id: team[name].id,
            action,
            reason: "Practice comparison",
            expires_at: new Date(Date.now() + 86400000).toISOString(),
          });
          rec(name + " receives " + action, grant.status === 201);
        }
      }
      return usage;
    }
    async function sign(saved) {
      const url = base + "?scenario=" + saved.id + "&version=" + saved.version;
      for (const [name, role] of roles) {
        const peer = await open(team[name]);
        await peer.goto(url);
        await peer.getByRole("combobox", { name: "Planning role" }).selectOption(role);
        await peer.getByRole("combobox", { name: "Review outcome" }).selectOption("reviewed");
        await by(peer, "Reason").fill("Checked the practice files");
        await by(peer, "Valid days").fill("3");
        const receipt = await clickFor(peer, "Record scenario review", "/reviews");
        rec(
          role + " reviews the exact version",
          receipt.version === saved.version && receipt.input_sha256 === saved.input_sha256,
        );
        await peer.context().close();
      }
      await p.goto(url);
      await txt(p, "Three internal reviews recorded. This simulation cannot authorize release.").waitFor();
      const packet = JSON.parse(await download("Review packet"));
      rec(
        "Three reviews retain internal hold",
        packet.synthetic &&
          packet.review_state === "reviewed" &&
          packet.status === "hold" &&
          !packet.release_authorized &&
          new Set(packet.reviews.map((r) => r.reviewer)).size === 3,
      );
      return packet;
    }
    async function download(name) {
      const [file] = await Promise.all([p.waitForEvent("download"), button(p, name).click()]);
      rec(name + " downloaded", !(await file.failure()));
      return readFileSync(await file.path(), "utf8");
    }
    async function save(version) {
      const saved = await clickFor(
        p,
        version === 1 ? "Save scenario" : "Save new version",
        version === 1 ? "/planning/scenarios" : "/revisions",
        201,
      );
      await txt(p, "Saved version " + version).waitFor();
      rec("Saved exact version " + version, saved.version === version && !saved.reviews.length);
      return saved;
    }
    async function capture(locator, name) {
      await locator.first().evaluate((el) => el.scrollIntoView({ block: "center" }));
      await view(p, name);
    }
    const practice = await makePart();
    const hashes = {};
    async function publish(source, update = 0) {
      await p.goto("/app/decisions/imports");
      await button(p, "New import").click();
      await p.getByRole("combobox", { name: /^Source/ }).selectOption(source);
      const example = await clickFor(p, "Load example", "/samples/" + source, 200, "GET");
      await p.getByText("This example uses fictional records", { exact: false }).first().waitFor();
      let rows;
      if (example.format === "csv") {
        const [header, ...lines] = example.content.trimEnd().split("\n");
        rows = lines.map((line) =>
          Object.fromEntries(header.split(",").map((key, i) => [key, line.split(",")[i]])),
        );
      } else rows = JSON.parse(example.content);
      const linked = {
        usage_id: practice.id,
        usage_version: "1",
        site_id: practice.site,
        drawing: "B",
        part_id: practice.design.part_number,
      };
      if (source === "teamcenter") Object.assign(rows[3], linked, { sha256: tube });
      else {
        if (source === "quality") rows = rows.slice(0, 1);
        rows.forEach((row) => Object.assign(row, linked));
      }
      if (source === "sap") rows.find((r) => r.kind === "stock").quantity = "4";
      if (source === "sap" && update) {
        rows.push({
          ...rows[3],
          kind: "invoice",
          source_key: "000024",
          parent_key: "000019",
          quantity: "4",
          currency: "USD",
          unit_price: update === 1 ? "9.26" : "9.25",
          revision: update === 1 ? "0001" : "0002",
          event_time: update === 1 ? rows[3].event_time : example.as_of,
        });
      }
      await p.getByRole("combobox", { name: /^Format/ }).selectOption("json");
      await p.getByRole("textbox", { name: /^Cursor/ }).fill("pilot-" + source + "-" + update);
      await p.getByRole("spinbutton", { name: /^Expected rows/ }).fill(String(rows.length));
      await p.getByRole("textbox", { name: "File contents" }).fill(JSON.stringify(rows));
      const draft = await clickFor(p, "Preview import", "/imports/preview", 201);
      const detail = (await req(p, "imports/" + draft.id)).data;
      rec(source + " clean staged file", detail.publishable);
      hashes[source] = detail.lineage[practice.id].snapshot_hash;
      await p.getByRole("checkbox", { name: /I checked the source/ }).check();
      const committed = await clickFor(p, "Publish snapshot", "/" + draft.id + "/publish");
      rec(source + " changes only the local snapshot", committed.external_writes === 0);
    }
    for (const source of ["sap", "teamcenter", "quality", "sourcing"]) await publish(source);
    await p.goto(base + "?exercise=spares-replay&usage=" + practice.id);
    const denied = await clickFor(p, "Run scenario", "/planning/preview");
    rec(
      "The wrong reference cannot qualify",
      denied.report.sector.reference_matches === false && !denied.report.sector.scope_eligible,
    );
    const first = await clickFor(p, "Match part reference", "/planning/preview");
    const cross = first.report.sector.source_check;
    rec(
      "Align four sources and retain unknown supplier cost",
      cross.source_count === 4 &&
        cross.usable_pieces === "4" &&
        cross.opening_pieces === 4 &&
        cross.linked_rows === 9 &&
        cross.dependency_rows === 1 &&
        !cross.issues.length &&
        !cross.missing.length &&
        cross.active_order_units === "10" &&
        first.inputs.spares.cost.price_cents === null,
    );
    rec(
      "Check every linked digest and reveal no prices",
      first.evidence.sources.every((s) => s.snapshot_hash === hashes[s.source]) &&
        !JSON.stringify(first.evidence.sources).includes("9.25"),
    );
    await section(p, "Source versions").click();
    await capture(p.getByText("Check the linked exports"), "paired-exports");
    const measured = await workspace.zoom(2);
    rec(
      "The linked sources fit native desktop zoom",
      measured.after.width <= 640 &&
        (await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)),
    );
    await p.getByText("Check the linked exports").evaluate((el) => el.scrollIntoView({ block: "start" }));
    const session = await p.context().newCDPSession(p);
    try {
      const { data } = await session.send("Page.captureScreenshot", { format: "png", fromSurface: true });
      const frame = Buffer.from(data, "base64");
      rec("Native zoom image covers the physical viewport", frame.readUInt32BE(16) === measured.before.width);
      writeFileSync(workspace.dir + "/linked-zoom.png", frame);
    } finally {
      await session.detach();
    }
    await workspace.zoom(1);
    const saved = await save(1);
    const author = await req(p, path(saved) + "/reviews", "POST", {
      role: "engineering",
      decision: "reviewed",
      expected_version: 1,
      input_sha256: saved.input_sha256,
      valid_days: 1,
      reason: "The preparer must not fill a review seat.",
    });
    rec("The preparer cannot sign their own trial", author.status === 403);
    const signed = await sign(saved);
    rec(
      "The packet identifies unbilled orders and no exchange",
      signed.report.sector.source_check.invoice_checks["No invoice"] === 1 &&
        signed.report.sector.source_check.external_writes === 0,
    );
    await publish("sap", 1);
    await p.goto(base + "?scenario=" + saved.id);
    await p.getByText("Linked exports changed since version 1").waitFor();
    rec(
      "An invoice change retires the signed packet",
      !(await button(p, "Review packet").count()) &&
        (await req(p, path(saved) + "/packet?version=1")).status === 409,
    );
    await capture(p.getByText("Linked exports changed since version 1"), "retired-review");
    const bad = await clickFor(p, "Run scenario", "/planning/preview");
    rec(
      "One cent over per piece leaves a visible discrepancy",
      bad.report.sector.source_check.invoice_checks["Invoice price differs"] === 1,
    );
    await capture(p.getByText(/An invoice differs/), "order-variance");
    const second = await save(2);
    await publish("sap", 2);
    await p.goto(base + "?scenario=" + saved.id);
    await p.getByText("Linked exports changed since version 2").waitFor();
    const corrected = await clickFor(p, "Run scenario", "/planning/preview");
    rec(
      "Corrected source uses the new digest",
      corrected.report.sector.source_check.invoice_checks["Matches ordered rate"] === 1 &&
        corrected.input_sha256 !== second.input_sha256,
    );
    const amended = await save(3);
    const report = await sign(amended);
    rec(
      "Prior approval was not inherited",
      report.evidence.sources.find((s) => s.source === "sap").snapshot_hash === hashes.sap &&
        report.review_sha256 !== signed.review_sha256,
    );
    const pair = await makePart(true);
    await p.goto(base + "?exercise=tooling-actuals&usage=" + pair.id);
    const matched = await clickFor(p, "Match part reference", "/planning/preview");
    rec("Matched paired fixture", matched.report.sector.reference_matches);
    await section(p, "Prepare a frozen estimate").click();
    await p.getByRole("combobox", { name: "Estimated route" }).selectOption("refurbish");
    const estimate = await clickFor(p, "Run estimate", "/planning/preview");
    rec("Clear static example invoices before prediction", !estimate.inputs.tooling.invoices.length);
    const anchor = await save(1);
    const template = await download("Download practice CSV");
    const [header, row] = template.trimEnd().split("\r\n");
    rec(
      "Template includes the exact use and order",
      row.includes(pair.id + ",1,Y,TOOL-8,B,USD") && row.endsWith(",,paid"),
    );
    await p.getByLabel(/Returned records CSV/).setInputFiles({
      name: "invalid.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(template.replace(",,paid", ",4.321,paid")),
    });
    await clickFor(p, "Compare returned file", "/planning/preview", 422);
    await p
      .getByText(/two decimal places/)
      .first()
      .waitFor();
    rec(
      "A malformed cost keeps the file editable, hides the packet and leaves the version intact",
      (await button(p, "Compare returned file").isEnabled()) &&
        !(await button(p, "Review packet").count()) &&
        (await req(p, path(anchor))).data.version === 1,
    );
    await capture(p.getByText(/two decimal places/), "cost-precision");
    async function compare(lines) {
      const csv = [header, ...lines].join("\r\n") + "\r\n";
      await p
        .getByLabel(/Returned records CSV/)
        .setInputFiles({ name: "practice.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
      rec("No packet for an unsaved file", !(await button(p, "Review packet").count()));
      const comparison = await clickFor(p, "Compare returned file", "/planning/preview");
      const trial = comparison.report.sector.returned;
      rec(
        "Exact bytes against original estimate",
        trial.forecast_version === 1 &&
          trial.forecast_sha256 === anchor.result_sha256 &&
          trial.file_sha256 === createHash("sha256").update(csv).digest("hex"),
      );
      return trial;
    }
    const none = await compare([row]);
    rec(
      "No price still checks physical quantities",
      none.accepted_pairs === 180 && none.invoice_cents === null && none.error_cents === null,
    );
    await capture(p.getByText(/Against saved version/), "no-price");
    await save(2);
    const priced = row.replace(",,paid", ",271.80,paid");
    const wrong = priced.replace("00019", "00020").replace(",B,USD", ",A,USD");
    const rejected = await compare([wrong, priced, priced]);
    rec(
      "Duplicate ignored and wrong revision excluded",
      rejected.duplicates === 1 && rejected.matched.length === 1 && rejected.excluded[0].invoice === "00020",
    );
    rec(
      "Per pair error is exactly one cent",
      rejected.invoice_cents === 27180 &&
        rejected.error_cents === 180 &&
        rejected.error_cents_per_pair === "1.0000",
    );
    await p.getByText(/00020 · Different revision/).waitFor();
    await section(p, "Production, timing").click();
    await capture(p.getByText(/Against saved version/), "returned-records");
    for (const width of [320, 390, 768, 1280, 1440]) await noClip(p, width, width === 320 ? "rtl" : "ltr");
    await noClip(p, 320, "rtl");
    await capture(p.getByText(/Against saved version/), "returned-narrow");
    await noClip(p, 1280);
    const badReturn = await save(3);
    const clean = await compare([priced.replace("271.80", "270.00")]);
    rec(
      "Correct the file without posting a saving",
      clean.error_cents === 0 &&
        clean.reconciled &&
        clean.realized_cents === null &&
        clean.validation_samples === 0,
    );
    const final = await save(4);
    const finalPacket = await sign(final);
    rec(
      "Destination packet reconciles the chosen route",
      finalPacket.report.sector.returned.estimate_cents === 27000 &&
        finalPacket.report.sector.returned.invoice_cents === 27000 &&
        finalPacket.report.sector.returned.external_writes === 0,
    );
    rec(
      "Earlier file still replays but cannot be exported",
      (await req(p, path(badReturn) + "/replay?version=3", "POST")).data.matches &&
        (await req(p, path(badReturn) + "/packet?version=3")).status === 409,
    );
    await capture(p.getByText(/Matched in this simulation/), "reconciled");
  },
  { desktopZoom: true },
);
