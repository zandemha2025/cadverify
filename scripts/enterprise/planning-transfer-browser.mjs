import { readFileSync } from "node:fs";
import { approvedUse } from "./approved-use.mjs";
import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(async (workspace) => {
  const { p, req, tube, rec, team, open, button, link, txt, view, section, by, clickFor, noClip } = workspace;
  const { approved } = await approvedUse(workspace);
  const base = "/app/decisions/planning";
  p.setDefaultTimeout(10000);
  const use = await req(p, "usages", "POST", {
    command_id: crypto.randomUUID(),
    expected_version: 0,
    mesh_hash: tube,
    design: {
      source: "Practice fixtures",
      part_number: "PAIR-01",
      revision: "B",
      iteration: "1",
      representation: "stl",
      units: "mm",
      lifecycle: "released",
      evidence: "Training drawing B",
    },
    site: "Y",
    program: "Paired fixture trial",
    occurrence: "J1",
    duty: "Dimensional inspection",
    variant: "Pair",
    requirements: { quantity: 180, process: "inspection_fixture", material: "aluminum", grade: "6061" },
  });
  rec("One mesh, independent scope", use.status === 201 && use.data.id !== approved.id);
  const roles = [
    ["engineering", "engineering"],
    ["quality", "quality"],
    ["purchasing", "sourcing"],
  ];
  for (const [name] of roles) {
    for (const action of ["read", name]) {
      const grant = await req(p, "usages/" + use.data.id + "/grants", "POST", {
        command_id: crypto.randomUUID(),
        expected_version: 1,
        user_id: team[name].id,
        action,
        reason: "Synthetic planning trial",
        expires_at: new Date(Date.now() + 864000000).toISOString(),
      });
      rec("Controlled role " + name + " · " + action, grant.status === 201);
    }
  }
  await p.goto(base + "?exercise=tooling-ramp&usage=" + use.data.id);
  await button(p, "Edit all inputs").click();
  const editor = p.locator("textarea.plan-json");
  const inputs = JSON.parse(await editor.inputValue());
  for (const row of inputs.tooling.uses) {
    row.mesh = tube;
    if (row.market === "EU") row.fixture = "F-03";
  }
  await editor.fill(JSON.stringify(inputs));
  const bound = await clickFor(p, "Run scenario", "/planning/preview");
  rec(
    "Reference matches but remains synthetic",
    bound.report.sector.reference_matches && bound.synthetic && bound.report.status === "hold",
  );
  rec(
    "A mixed family keeps both ordered pairs on the transferred fixture",
    bound.report.sector.pairs_possible && bound.report.sector.transfer_status === "review" &&
      bound.report.sector.options[0].calendar.arrival_min === 582 &&
      bound.inputs.tooling.uses.filter((row) => row.fixture === "F-02").map((row) => row.id).sort().join() ===
        "MLNA,MRNA,SLNA,SRNA",
  );
  const saved = await clickFor(p, "Save scenario", "/planning/scenarios", 201);
  await txt(p, "Saved version 1").waitFor();
  const path = "planning/scenarios/" + saved.id;
  const url = p.url();
  const snapshots = [];
  for (const [name, role] of roles) {
    const peer = await open(team[name]);
    await peer.goto(url);
    await txt(peer, "Saved version 1").waitFor({ timeout: 8000 });
    await view(peer, "before-" + name);
    if (name === "engineering") {
      await by(peer, "Shift minutes").fill("641");
      rec(
        "A changed draft hides the prior packet and review controls",
        !(await button(peer, "Record scenario review").count()) &&
          !(await button(peer, "Review packet").count()),
      );
      await view(peer, "recheck-before-review");
      await button(peer, "Reset assumptions").click();
      await button(peer, "Discard changes").click();
    }
    await peer.getByRole("combobox", { name: "Planning role" }).selectOption(role);
    await peer.getByRole("combobox", { name: "Review outcome" }).selectOption("reviewed");
    await by(peer, "Reason").fill("Reviewed training revision B");
    await by(peer, "Valid days").fill("3");
    const receipt = await clickFor(peer, "Record scenario review", "/reviews");
    snapshots.push(receipt);
    await peer.context().close();
  }
  const signed = snapshots.at(-1);
  rec(
    "Three distinct internal reviews, no release",
    signed.pending_reviews.length === 0 &&
      new Set(signed.reviews.map((r) => r.reviewer)).size === 3 &&
      signed.report.denied_actions.includes("release"),
  );
  rec(
    "An outdated review set cannot download a newer packet",
    (await req(p, path + "/packet?version=1&review_sha256=" + saved.review_sha256)).status === 409,
  );
  await p.reload();
  await txt(p, "Saved version 1").waitFor();
  await button(p, "Finance").click();
  await section(p, "Realized savings").click();
  await p.getByText(/Quality · Member/).waitFor();
  const [download] = await Promise.all([p.waitForEvent("download"), button(p, "Review packet").click()]);
  rec(
    "Version-bound packet downloaded",
    download.suggestedFilename().endsWith("-v1.json") && !(await download.failure()),
  );
  const packet = JSON.parse(readFileSync(await download.path(), "utf8"));
  rec(
    "Packet pins the three named simulation reviews and the held business scope",
    packet.review_sha256 === signed.review_sha256 &&
      packet.review_state === "reviewed" &&
      packet.synthetic &&
      packet.reviews.length === 3 &&
      !packet.release_authorized,
  );
  await txt(p, "Three internal reviews recorded. This simulation cannot authorize release.").waitFor();
  await view(p, "three-reviews");
  await button(p, "Result").click();
  await section(p, "Facility, transfer").click();
  await by(p, "Insert revision").fill("C");
  const change = await clickFor(p, "Run scenario", "/planning/preview");
  rec(
    "Only four dependent uses reopen",
    change.report.sector.affected_uses.join() === "MLNA,MRNA,SLNA,SRNA" &&
      change.report.sector.transfer_status === "hold",
  );
  await section(p, "Physical fixture").click();
  await view(p, "changed-insert");
  const next = await clickFor(p, "Save new version", "/revisions", 201);
  await txt(p, "Saved version 2").waitFor();
  rec(
    "Version two saves the previewed inputs and result",
    next.id === saved.id && next.version === 2 &&
      next.input_sha256 !== saved.input_sha256 && next.input_sha256 === change.input_sha256 &&
      next.result_sha256 !== saved.result_sha256 && next.result_sha256 === change.result_sha256,
  );
  rec("Version two needs all reviews", next.pending_reviews.length === 3 && next.reviews.length === 0);
  rec("Old packet refused", (await req(p, path + "/packet?version=1")).status === 409);
  rec("Unaffected usage still reviewed", (await req(p, "usages/" + approved.id)).data.decision.release_ready);
  await link(p, "Previous version").click();
  await txt(p, "Saved version 1").waitFor();
  rec(
    "Retain history and deny stale download",
    (await p.getByText(/No longer current/).count()) === 3 && !(await button(p, "Review packet").count()),
  );
  const oldReport = p.getByRole("region", { name: "Scenario results" });
  const heldTitle = oldReport.getByRole("heading", { name: "Saved result is out of date", exact: true });
  await heldTitle.waitFor();
  rec(
    "A superseded result keeps its history without a current recommendation",
    (await oldReport.locator('[data-state="hold"]').count()) > 0 &&
      (await oldReport.locator(".plan-choice").count()) === 0 &&
      (await oldReport.getByText("Historical calculation · on hold", { exact: true }).count()) === 1,
  );
  await view(p, "older-revision");
  await noClip(p, 320, "rtl");
  await button(p, "Results").click();
  await heldTitle.waitFor();
  await button(p, "Assumptions").click();
  await button(p, "Edit all inputs").click();
  const original = await editor.inputValue();
  const copy = JSON.parse(original);
  copy.tooling.facility.suspensions = [[6, 7]];
  await editor.fill(JSON.stringify(copy));
  const rerun = await clickFor(p, "Run scenario", "/planning/preview");
  const denied = txt(oldReport, "Site eligibility is denied.");
  await denied.waitFor();
  const result = rerun.report.sector;
  rec(
    "A suspended receipt blocks every arrival in a historical rerun",
    copy.tooling.transfer.received_day === 6 && saved.report.sector.options[0].calendar.arrival_min === 582 &&
      rerun.usage_id === saved.usage_id && rerun.input_sha256 !== saved.input_sha256 &&
      result.facility_status === "denied" && result.transfer_status === "hold" && result.options.length === 5 &&
      result.options.every(row => !row.calendar.assignments.length && row.calendar.arrival_min === null) &&
      !(await button(p, "Save new version").count()) && !(await button(p, "Review packet").count()),
  );
  await noClip(p, 320, "rtl");
  await denied.evaluate(el => el.scrollIntoView({ block: "center" }));
  await view(p, "suspended-receipt-320");
  await button(p, "Assumptions").click();
  await button(p, "Reset assumptions").click();
  await button(p, "Discard changes").click();
  await button(p, "Edit all inputs").click();
  const restored = await editor.inputValue();
  await button(p, "Use form").click();
  await button(p, "Results").click();
  await heldTitle.waitFor();
  const earlier = (await req(p, path + "?version=1")).data;
  const latest = (await req(p, path)).data;
  rec(
    "Reset on a phone restores the superseded hold without changing either saved version",
    restored === original && (await oldReport.locator('[data-state="hold"]').count()) > 0 &&
      !(await oldReport.locator(".plan-choice").count()) && !(await button(p, "Review packet").count()) &&
      earlier.stale && earlier.input_sha256 === saved.input_sha256 && earlier.result_sha256 === saved.result_sha256 &&
      latest.version === 2 && latest.input_sha256 === next.input_sha256 && latest.result_sha256 === next.result_sha256,
  );
  await noClip(p, 320, "rtl");
  await heldTitle.evaluate(el => el.scrollIntoView({ block: "center" }));
  await view(p, "superseded-reset-320");
  await noClip(p, 1280, "ltr");

  const lot = await req(p, "quality/cases", "POST", {
    command_id: crypto.randomUUID(),
    usage_id: use.data.id,
    usage_version: use.data.version,
    lot: "NEW-LOT",
    specification: "Demo tooling v1",
    quantity: 180,
    reason: "Missing certificate on this use.",
  });
  rec(
    "Open the quality hold against the linked physical use",
    lot.status === 201 && lot.data.status === "missing",
  );
  await p.goto(base + "?scenario=" + saved.id);
  await p.getByText(/On hold · Lot inspection/).waitFor();
  rec("A lot hold removes the simulation packet", !(await button(p, "Review packet").count()));
  await view(p, "linked-lot-hold");
  await link(p, "Inspect this lot").click();
  await txt(p, "Certificate missing").waitFor();
  rec(
    "The planning alert links to the corresponding quality case",
    (await link(p, "Open record").getAttribute("href"))?.endsWith("?case=" + lot.data.id),
  );
  await view(p, "linked-lot-record");

  const run = async (id, group, field, value) => {
    await p.goto(base + "?exercise=" + id);
    await section(p, group).click();
    await by(p, field).fill(value);
    return (await clickFor(p, "Run scenario", "/planning/preview")).report.sector;
  };
  const sister = await run("tooling-ramp", "Facility, transfer", "Requested facility", "Y-2");
  rec(
    "Sibling plant does not inherit qualification",
    sister.facility_status === "unknown" && sister.plan === "hold",
  );
  const life = await run("tooling-ramp", "Tool life", "Reserved cycles", "160");
  rec("Exhausted remaining physical life", life.available_cycles === 0 && life.replacement_promise === null);
  const absent = await run("tooling-ramp", "Production calendar", "inspector shift 1 end", "400");
  rec("An unavailable inspector stops the exact fit", absent.options[0].calendar.unbooked.length > 0);
  await section(p, "Refurbish calendar").click();
  await view(p, "inspector");
  const evidence = await run("tooling-ramp", "Facility, transfer", "MRSL · DEMO-MRSL expiry day", "9");
  rec("Only input evidence expires", evidence.missing_evidence.join() === "MRSL");
  const check = await run("spares-replay", "Scope and stock", "Measured length · um", "30051");
  rec(
    "One micrometre over tolerance blocks lot",
    !check.lot_reviewed && check.inspection_results[0].status === "outside acceptance criteria",
  );
  const measurements = p.getByRole("region", { name: "Lot measurements" });
  await measurements.getByText("30051 um", { exact: true }).waitFor();
  await measurements.evaluate((el) => el.scrollIntoView({ block: "center" }));
  rec(
    "The report displays the actual value, range and hold together",
    (await measurements.getByText("29950 to 30050 um", { exact: true }).isVisible()) &&
      (await measurements.getByText(/outside acceptance criteria/i).isVisible()),
  );
  await view(p, "measurement");
  await noClip(p, 320, "rtl");
  await measurements.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await view(p, "measurement-narrow");
  await noClip(p, 1280, "ltr");
  await p.goto(base + "?exercise=tooling-review");
  const trial = await clickFor(p, "Save scenario", "/planning/scenarios", 201);
  await txt(p, "Saved version 1").waitFor();
  rec(
    "Process study has no release packet",
    !(await button(p, "Review packet").count()) &&
      (await req(p, "planning/scenarios/" + trial.id + "/packet")).status === 409,
  );
  await button(p, "Run scenario").click();
  await p.locator(".plan-report").getByText("Process review required", { exact: true }).waitFor();
  await noClip(p, 320, "rtl");
  await view(p, "process");
});
