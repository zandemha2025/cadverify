// Disposable users, a local production build and synthetic geometry only.
import { readFile } from "node:fs/promises";
import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(
  async ({ p, team, rec, open, req, tube, button, by, tubeBytes, noClip, view, clickFor, section }) => {
    const url = "/app/decisions/transition",
      api = "usages/transition";
    await p.goto(url);
    const exact = (name) => p.getByText(name, { exact: true });
    await exact("No legacy sources in this organization.").waitFor();
    await exact("No declared uses for this year.").waitFor();
    await view(p, "empty", true);
    await p.goto("/app/check");
    await by(p, "Choose a CAD file to check").setInputFiles({
      name: "ring.stl",
      mimeType: "model/stl",
      buffer: tubeBytes,
    });
    const [cost] = await Promise.all([
      p.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/api/proxy/validate/cost"), {
        timeout: 120000,
      }),
      button(p, "Check it").click(),
    ]);
    rec("A real cost decision created the file", cost.ok());
    await p.locator("section.prog").getByRole("heading", { name: "Checked", exact: true }).waitFor();
    const old = await req(p, "part-context/" + tube, "PUT", { annual_volume: 10, buy_price: { usd_each: 12.5 } });
    rec("Legacy annual demand is stored", old.status === 200);
    const create = async (site, quantity, annual_volume) => {
      const saved = await req(p, "usages", "POST", {
        command_id: crypto.randomUUID(),
        expected_version: 0,
        mesh_hash: tube,
        site,
        design: {
          source: "Fixture library",
          part_number: "00017",
          revision: "B",
          iteration: "1",
          representation: "stl",
          units: "mm",
          lifecycle: "released",
          evidence: "Demonstration B-07",
        },
        program: "Service kits",
        occurrence: "007A",
        duty: "Label fixture",
        variant: "Left",
        requirements: {
          quantity,
          annual_volume,
          demand_year: 2031,
          demand_basis: "flat",
          process: "cnc_3axis",
          material: "aluminum",
          tolerance_class: "standard",
          buy_price: { usd_each: 12.5 },
        },
      });
      rec("Controlled use created", saved.status === 201);
      return saved.data;
    };
    const a = await create("East shop", 250, 10);
    const b = await create("測定工場-الرياض-" + "长".repeat(144), 80, 20);
    await p.goto(url);
    await exact("Individual file controls").waitFor();
    await by(p, "Demand year").fill("2031");
    await exact("30 units · USD 375.00").waitFor();
    const [file] = await Promise.all([p.waitForEvent("download"), button(p, "Download demand JSON").click()]);
    const rows = JSON.parse(await readFile(await file.path(), "utf8"));
    rec(
      "Annual download has two exact usage versions for the same bytes",
      rows.rows.length === 2 &&
        [a, b].every((use) =>
          rows.rows.some(
            (row) =>
              row.usage_id === use.id && row.requirements_hash === use.requirements_hash && row.mesh_hash === tube,
          ),
        ),
    );
    await view(p, "preview", true);
    const submit = async (label, nextMode) => {
      const form = p.locator("form").filter({ has: p.getByRole("button", { name: label, exact: true }) });
      await form
        .locator("textarea")
        .fill("Reviewed original file and dollar amounts in this disposable organization.");
      const required = form.getByRole("checkbox");
      for (const check of await required.all()) await check.check();
      const report = await clickFor(p, label, "/" + api);
      rec("State changed to " + nextMode, report.mode === nextMode && report.journal_valid);
      await p
        .getByText("Migration history · " + report.version + (report.version === 1 ? " event" : " events"), {
          exact: true,
        })
        .waitFor();
      rec("Selected demand year survives " + label, (await by(p, "Demand year").inputValue()) === "2031");
      return report;
    };
    const change = async (label, nextMode) => {
      await section(p, label).click();
      return submit(label, nextMode);
    };
    const captured = await change("Capture source records", "shadow");
    rec(
      "One preserved source with two candidates and no automatic assignment",
      captured.pending === 1 &&
        captured.rows[0].choices.length === 2 &&
        !captured.rows[0].usage_id &&
        captured.legacy.digest === captured.journal.digest,
    );
    const source = captured.rows[0];
    await by(p, "Find a file or original ID").fill(source.legacy_ids.decision[0]);
    await section(p, "Needs review").click();
    const east = p.getByRole("radio", { name: /East shop/ });
    rec("No default revision picked", !(await east.isChecked()));
    await noClip(p, 390);
    await east.scrollIntoViewIfNeeded();
    await view(p, "narrow");
    await noClip(p, 320, "rtl");
    await noClip(p, 1380);
    await east.check();
    await view(p, "selected", true);
    const reviewed = await submit("Save source review", "shadow");
    rec(
      "Only the selected source maps to historical spending",
      reviewed.mapped.usd === "125.00" && reviewed.rows[0].usage_id === a.id,
    );
    await change("Enable controlled requirements", "enabled");
    const path = "usages/" + a.id;
    const edit = () =>
      req(p, path, "PATCH", {
        command_id: crypto.randomUUID(),
        expected_version: 1,
        requirements: { annual_volume: 15 },
      });
    rec("A single scoped edit is committed", (await edit()).status === 200);
    await button(p, "Refresh preview").click();
    await exact("1 pending · 0 blocked · 0 mapped · 0 unresolved").waitFor();
    const frozen = await change("Pause changes", "frozen");
    rec(
      "Rollback cannot discard scoped work",
      !frozen.rollback_safe && !(await section(p, "Restore individual controls").count()),
    );
    rec("Frozen policy rejects writes", (await edit()).status === 503);
    await view(p, "frozen", true);
    await change("Replay journal", "shadow");
    const after = (await req(p, path)).data;
    rec(
      "Replay keeps the scoped edit without changing the other site",
      after.version === 2 &&
        after.requirements.annual_volume === 15 &&
        (await req(p, "usages/" + b.id)).data.version === 1,
    );
    await view(p, "replayed", true);
    const limit = 2147483647;
    const extreme = await req(p, "usages/" + b.id, "PATCH", {
      command_id: crypto.randomUUID(),
      expected_version: 1,
      requirements: {
        demand_year: 2032,
        annual_volume: null,
        demand_basis: "bom",
        parent_assembly: "R",
        units_per_parent: limit,
        bom_roots_per_year: limit,
      },
    });
    rec("Largest supported assembly occurrence saved", extreme.status === 200);
    await by(p, "Demand year").fill("2032");
    const count = String(BigInt(limit) ** 2n);
    await exact(count + " priced units").waitFor();
    const [large] = await Promise.all([p.waitForEvent("download"), button(p, "Download demand JSON").click()]);
    const downloaded = JSON.parse(await readFile(await large.path(), "utf8"));
    rec(
      "Browser receives exact assembly units and cents",
      downloaded.rows[0].units === count &&
        downloaded.totals.build.units === count &&
        downloaded.totals.build.usd === "57646075176655257612.50",
    );
    await noClip(p, 320);
    await view(p, "max-demand", true);
    const viewer = await open(team.engineering);
    await viewer.goto(url);
    await viewer.getByText("Source review is for customer administrators").waitFor();
    rec(
      "Unauthorized user has no annual rows or migration authority",
      !(await viewer.getByText("East shop").count()) && (await req(viewer, api)).status === 403,
    );
  },
);
