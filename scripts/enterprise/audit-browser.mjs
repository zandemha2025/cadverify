// Observe an interrupted delivery and a second administrator's reconciliation using the isolated workspace.
import { randomUUID, createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(
  async ({ p, team, open, rec, req, button, txt, section, view, noClip, zoom, clickFor, dir }) => {
    const control = "tenant-controls";
    const audit = control + "/audit";
    const home = "/app/decisions/controls";
    const click = (page, label) => button(page, label).click();
    async function go(page) {
      await page.goto(home);
      await click(page, "Audit");
    }
    async function screen(page, locator, name) {
      await locator.waitFor();
      await locator.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await view(page, name);
    }
    async function download(page, kind) {
      const [file] = await Promise.all([page.waitForEvent("download"), click(page, "Download " + kind)]);
      return readFileSync(await file.path());
    }
    const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
    const localNote = "To check · تفويض · " + "Bestätigungsunterlagen".repeat(4) + " · 監査";
    await go(p);
    await txt(p, "No events recorded.").waitFor();
    rec(
      "An unconfigured account cannot prepare an empty delivery",
      !(await button(p, "Prepare export").count()),
    );
    await click(p, "Profile");
    await p.getByLabel(/^I accept legal ownership/).check();
    await click(p, "Save policy");
    await txt(p, "Organization policy saved.").first().waitFor();
    let version = 1;
    async function change(method, path, fields) {
      const input = { command_id: randomUUID(), expected_version: version, ...fields };
      const saved = await req(p, control + "/" + path, method, input);
      rec(
        "Policy " + (version + 1) + " records " + path.split("/")[0],
        saved.status === 200 && saved.data.version === version + 1,
      );
      version++;
      return saved.data;
    }
    async function hold() {
      const saved = await change("POST", "holds", { reason: localNote });
      const active = saved.holds.find((row) => !row.released_at);
      await change("POST", "holds/" + active.id + "/release", { reason: localNote });
    }
    const rules = (days) => change("PUT", "retention", { rules: [{ data_class: "audit", days }] });
    const pause = (incident_hold) =>
      change("PUT", "profile", { profile: { legal_owner_id: team.owner.id, incident_hold } });
    await hold();
    await rules(30);
    await pause(true);
    rec("The incident blocks a disallowed read", (await req(p, "imports")).status === 409);
    await pause(false);
    await hold();
    await rules(45);
    await go(p);
    await txt(p, "10 events recorded").waitFor();
    const before = (await req(p, audit)).data;
    rec(
      "Ten initial actions are queued before export",
      before.counts.queued === 10 && before.counts.pending === 0 && before.counts.acknowledged === 0,
    );
    const expected = [
      "controls.profile",
      "controls.hold",
      "controls.release_hold",
      "controls.retention",
      "controls.profile",
      "access.denied",
      "controls.profile",
      "controls.hold",
      "controls.release_hold",
      "controls.retention",
    ];
    const ordered = [...before.items].reverse();
    rec(
      "The incident denial and both holds have distinct event IDs",
      JSON.stringify(ordered.map((e) => e.action)) === JSON.stringify(expected) &&
        new Set(ordered.map((e) => e.id)).size === 10 &&
        ordered[5].result === "denied" &&
        ordered[5].reason === "incident_hold",
    );
    rec(
      "Each hold and release share exactly one resource",
      ordered[1].resource === ordered[2].resource &&
        ordered[7].resource === ordered[8].resource &&
        ordered[1].resource !== ordered[7].resource,
    );
    let lost;
    let interrupted;
    await p.route(
      "**/tenant-controls/audit/export*",
      async (route) => {
        const committed = await route.fetch();
        lost = await committed.json();
        interrupted = performance.now();
        await route.abort("failed");
      },
      { times: 1 },
    );
    await click(p, "Prepare export");
    await p
      .getByText(/response didn’t arrive/)
      .first()
      .waitFor();
    const pending = (await req(p, control + "/administration")).data.pending;
    rec(
      "Losing the response preserves the committed delivery",
      pending.count === 10 && pending.id === lost.id && pending.digest === lost.digest,
    );
    await screen(p, p.getByText(/response didn’t arrive/).first(), "interrupted");
    await click(p, "Check for pending delivery");
    await click(p, "Recover pending export");
    const first = await download(p, "JSON");
    const recovered = performance.now();
    const batch = JSON.parse(first);
    rec(
      "Retry one recovers all ten event IDs in order",
      JSON.stringify(batch) === JSON.stringify(lost) &&
        JSON.stringify(batch.events) === JSON.stringify(ordered),
    );
    rec("A legal hold reason never enters the download", !first.includes(localNote));
    const sorted = (record) =>
      Object.fromEntries(
        Object.keys(record)
          .sort()
          .map((k) => [k, record[k]]),
      );
    rec(
      "Every event and batch digest recomputes independently",
      hash({ events: batch.events.map(sorted) }) === batch.digest &&
        batch.events.every(({ digest, ...e }) => hash(sorted(e)) === digest),
    );
    const deputy = await open(team.deputy);
    await go(deputy);
    const restored = await clickFor(deputy, "Recover pending export", "/audit/export");
    await section(deputy, "Review actions in this delivery").click();
    await section(deputy, "access.denied · denied · 1 event").click();
    await txt(deputy, ordered[5].id).first().waitFor();
    await txt(deputy, "controls.hold · allowed · 2 events").waitFor();
    await screen(deputy, txt(deputy, ordered[5].id).first(), "actions");
    await section(deputy, "Review actions in this delivery").click();
    rec(
      "Retry two by a different administrator returns identical bytes",
      first.equals(await download(deputy, "JSON")) && restored.id === batch.id,
    );
    writeFileSync(
      dir + "/replay.json",
      JSON.stringify(
        {
          measurement: "Local elapsed time from the dropped response through each JSON download",
          first_ms: Math.round(recovered - interrupted),
          second_ms: Math.round(performance.now() - interrupted),
          event_count: batch.events.length,
          batch_digest: batch.digest,
          json_sha256: createHash("sha256").update(first).digest("hex"),
        },
        null,
        2,
      ),
    );
    const csv = await download(deputy, "CSV");
    rec(
      "The CSV and JSON contain the same ten event IDs",
      csv
        .toString()
        .trim()
        .split("\r\n")
        .slice(1)
        .map((row) => row.split(",")[0])
        .join() === ordered.map((row) => row.id).join(),
    );
    const acknowledge = deputy.getByLabel(/^I verified receipt/);
    const input = deputy.getByLabel(/^Compare returned file/);
    let sent = false;
    const marker = "local-comparison-only";
    deputy.on("request", (request) => {
      if (request.postData()?.includes(marker)) sent = true;
    });
    async function check(buffer, ext = "json") {
      await input.setInputFiles({ name: "audit." + ext, mimeType: "application/octet-stream", buffer });
    }
    await check(Buffer.from(marker));
    await deputy.getByText(/File differs from this delivery/).waitFor();
    rec(
      "A mismatched file blocks confirmation and stays in the browser",
      !sent && (await acknowledge.isDisabled()) && (await button(deputy, "Acknowledge receipt").isDisabled()),
    );
    await screen(deputy, deputy.getByText(/File differs from this delivery/), "mismatch");
    await check(csv, "csv");
    const matches = deputy.getByText(/File matches this delivery byte for byte/);
    await matches.waitFor();
    rec("Unchanged CSV matches the server replay", await acknowledge.isEnabled());
    await acknowledge.check();
    const altered = Buffer.from(first);
    altered[1] = 33;
    await check(altered);
    await deputy.getByText(/File differs from this delivery/).waitFor();
    rec(
      "Changing one byte clears prior consent",
      (await acknowledge.isDisabled()) && !(await acknowledge.isChecked()),
    );
    await check(first);
    await matches.waitFor();
    await screen(deputy, matches, "matched");
    rec(
      "Original JSON verifies without acknowledging automatically",
      !(await acknowledge.isChecked()) && (await req(deputy, audit)).data.counts.pending === 10,
    );
    const viewer = await open(team.viewer);
    rec(
      "Viewer cannot read or confirm the audit",
      (await req(viewer, audit)).status === 403 &&
        (
          await req(viewer, audit + "/export", "POST", {
            command_id: batch.id,
            expected_version: version,
            acknowledge: batch.digest,
          })
        ).status === 403,
    );
    await viewer.close();
    const outside = await open(team.outside);
    const other = (await req(outside, audit + "?event_id=" + ordered[0].id)).data;
    rec(
      "A second organization has no event or delivery match",
      !other.items.length && !other.delivery && !other.deliveries.length && other.counts.recorded === 0,
    );
    await outside.close();
    await acknowledge.check();
    await click(deputy, "Acknowledge receipt");
    await txt(deputy, "Audit delivery acknowledged.").first().waitFor();
    await txt(deputy, "No events waiting for delivery.").waitFor();
    const monitor = (await req(p, audit)).data;
    const delivery = monitor.deliveries[0];
    rec(
      "One acknowledged batch records both customer administrators",
      monitor.counts.acknowledged === 10 &&
        monitor.counts.queued === 0 &&
        monitor.counts.pending === 0 &&
        delivery.requested_by === ordered[0].principal &&
        delivery.acknowledged_by &&
        delivery.acknowledged_by !== delivery.requested_by,
    );
    await section(deputy, "Acknowledged · 10 events").click();
    await screen(deputy, txt(deputy, "Acknowledged by").first(), "receipt");
    await click(deputy, "Reopen delivery");
    await check(first);
    await matches.waitFor();
    rec(
      "Historical replay validates the original copy without reopening receipt",
      !(await button(deputy, "Acknowledge receipt").count()),
    );
    await click(deputy, "Back to current delivery");
    const find = deputy.getByLabel("Find event ID");
    await find.fill(localNote.repeat(5));
    await find.press("Enter");
    await deputy.getByText(/Use the 26 characters/).waitFor();
    await find.fill("0".repeat(26));
    await find.press("Enter");
    await txt(deputy, "No matching event in this organization.").first().waitFor();
    rec(
      "Invalid and unknown event identifiers return no unrelated entries",
      !(await txt(deputy, "Event ID").count()),
    );
    await find.fill(ordered[5].id.toLowerCase());
    await find.press("Enter");
    await txt(deputy, ordered[5].id).first().waitFor();
    rec(
      "The denial lookup resolves one exact event and its delivery",
      (await txt(deputy, "Event ID").count()) === 1 &&
        (await txt(deputy, ordered[5].digest).isVisible()) &&
        (await deputy.getByText("Acknowledged · " + delivery.id).isVisible()),
    );
    await screen(deputy, txt(deputy, "Event ID"), "lookup");
    for (const width of [320, 390, 768, 1280, 1440]) {
      await noClip(deputy, width, width === 320 ? "rtl" : "ltr");
      if (width === 320) await screen(deputy, txt(deputy, "Event ID"), "lookup-rtl");
    }
    await go(p);
    await section(p, "Acknowledged · 10 events").click();
    await zoom(2);
    await screen(p, txt(p, "Acknowledged by").first(), "history-zoom");
    rec(
      "Delivery receipts fit at native 200 percent",
      await p.evaluate(() => innerWidth <= 700 && document.documentElement.scrollWidth <= innerWidth),
    );
    await zoom(1);
    await deputy.close();
  },
  { desktopZoom: true },
);
