// Use an isolated V4 lab. The optional encrypted round trip needs disposable tenant keys.
import { readFileSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(async ({ p, team, open, rec, view, button, noClip, req }) => {
  const url = "/app/decisions/controls";
  const title = (page) => page.getByRole("heading", { name: "Organization controls" });
  const go = async (page = p) => {
    await page.goto(url);
    await title(page).waitFor();
  };
  const nav = async (name) => button(p, name).click();
  const field = (label, page = p) => page.getByLabel(new RegExp("^" + label));
  const value = async (label, v) => field(label).fill(v);
  const notice = async (text) => p.getByText(text, { exact: true }).first().waitFor();
  const snap = async (name) => {
    await p.evaluate(() => scrollTo(0, 0));
    await view(p, name);
  };
  const state = async () => (await req(p, "tenant-controls")).data;
  const save = async (label, message) => {
    await nav(label);
    await notice(message);
  };
  const verifyDownload = async (label) => {
    const [download] = await Promise.all([p.waitForEvent("download"), nav(label)]);
    return readFileSync(await download.path());
  };
  await go();
  rec("Authenticated controls page loads", new URL(p.url()).pathname === url && await title(p).isVisible());
  await snap("entry");
  await nav("Save policy");
  rec("Legal ownership requires consent", (await state()).version === 0);
  await field("I accept legal ownership").check();
  await value("API key lifetime", "45");
  await field("Engineering").check();
  await nav("Deployment");
  await button(p, "Keep editing").focus();
  await p.keyboard.press("Enter");
  rec("Keyboard cancellation keeps the policy draft", (await field("API key lifetime").inputValue()) === "45");
  await p.context().setOffline(true);
  try {
    await nav("Save policy");
    await p.getByText(/offline. Reconnect/i).waitFor();
    rec("Offline failure keeps the selected review role", await field("Engineering").isChecked());
  } finally {
    await p.context().setOffline(false);
  }
  await save("Save policy", "Organization policy saved.");
  const first = await state();
  rec(
    "Policy save persists the active owner and governance",
    first.version === 1 &&
      first.profile.legal_owner_id === team.owner.id &&
      first.profile.review.admin_seats.includes("engineering") &&
      first.profile.max_key_days === 45,
  );
  rec("Local session cannot force single sign-on", await field("Require single sign-on").isDisabled());
  const picker = p.locator('input[aria-label="Check a part (top bar file picker)"]');
  await picker.waitFor({ state: "attached" });
  for (const paused of [true, false]) {
    await field("Pause uploads").setChecked(paused);
    await field("I reviewed how").check();
    const [membership] = await Promise.all([
      p.waitForResponse((r) => new URL(r.url()).pathname === "/api/proxy/orgs"),
      save("Save policy", "Organization policy saved."),
    ]);
    if (paused) {
      // Pending checks also hide the picker. Wait for the confirmed restriction.
      await p.locator("#v4-check-blocked").filter({ hasText: "paused uploads during an incident" }).waitFor({ state: "attached" });
    }
    await picker.waitFor({ state: paused ? "detached" : "attached" });
    rec(
      paused ? "A saved pause removes the picker without a reload" : "Resuming restores the picker in the same tab",
      membership.ok() && (await membership.json()).upload_mode === (paused ? "paused" : "standard") &&
        (await title(p).isVisible()) && (await p.getByRole("button", { name: "Check a part", exact: true }).isDisabled()) === paused,
    );
    rec(
      paused ? "Incident pause recorded" : "Incident pause lifted",
      (await state()).profile.incident_hold === paused,
    );
  }
  await nav("Deployment");
  await value("Required data region", "fixture-east");
  for (const name of ["Web", "API", "Worker", "Schema"])
    await value(name + " release", name === "Web" ? "stale" : "synthetic-release");
  await nav("Save deployment");
  await notice("The release differs across components. Reconcile the evidence before saving.");
  rec("Mixed evidence leaves policy unchanged", (await state()).version === 3);
  await value("Web release", "synthetic-release");
  await save("Save deployment", "Deployment details recorded.");
  await field("Data or service").selectOption("upload");
  await field("Processing decision").selectOption("allowed");
  const longName = "NordrheinWestfalenMaschinenbauQualitätssicherungUndVerfahrenstechnikGmbH";
  for (const [label, text] of Object.entries({
    Processor: longName,
    "Processing region": "fixture-east",
    "Data classification": "Synthetic",
    "Key owner": "الرياض · 試験",
    "Access route": "Private test",
    "Disposal method": "On expiry",
    "Contract reference": "Synthetic",
    "Evidence date": "2025-01-01",
    "Valid through": new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
  }))
    await value(label, text);
  await save("Save evidence", "Evidence recorded for Upload.");
  rec(
    "Multilingual inventory survives a database reload",
    (await state()).profile.inventory.find((x) => x.kind === "upload").key_owner.includes("試験"),
  );
  await nav("Encrypted files");
  await notice("Upload and download are paused. Review the file readiness checks.");
  rec("Missing processing decisions and retention block upload", (await field("Original file").count()) === 0);
  await nav("Retention");
  for (const [kind, days, method] of [
    ["originals", 1, "delete"],
    ["backups", 90, "provider_disposal"],
  ]) {
    await field("Data class").selectOption(kind);
    await value("Days from creation", String(days));
    if (kind === "originals") {
      p.once("dialog", (dialog) => dialog.dismiss());
      await field("Data class").selectOption("backups");
      rec(
        "Cancelled class change preserves unsaved retention",
        (await field("Data class").inputValue()) === "originals" &&
          (await field("Days from creation").inputValue()) === "1",
      );
    }
    await field("Disposal method").selectOption(method);
    await field("I reviewed the effect").check();
    await save("Save retention", "Retention saved for " + kind + ".");
  }
  const pre = await state();
  rec(
    "Backup schedule is separate from original",
    pre.retention.backups.days === 90 && pre.retention.originals.days === 1,
  );
  await p.getByText("New legal hold", { exact: true }).click();
  await value("Reason for the hold", longName + " · شرط الحفظ · 広島");
  await field("I confirm the organization-wide hold").check();
  await save("Place hold", "Legal hold recorded.");
  await p.reload();
  await title(p).waitFor();
  rec("Open hold prevents ownership transfer", (await button(p, "Transfer ownership").count()) === 0);
  await nav("Retention");
  await p.getByText("Review release", { exact: true }).click();
  for (const width of [320, 390, 640, 768, 1280, 1440]) {
    await noClip(p, width, width === 390 ? "rtl" : "ltr");
    if (width === 390) {
      const ordered = await p
        .locator(".control-center .desk-event small")
        .first()
        .evaluate((node) => {
          const value = node.querySelector("time")?.firstChild ?? node.firstChild;
          const range = document.createRange();
          const firstDay = value.textContent.indexOf(" ");
          range.setStart(value, 0);
          range.setEnd(value, firstDay);
          const day = range.getBoundingClientRect();
          range.setStart(value, firstDay + 1);
          range.setEnd(value, firstDay + 4);
          const month = range.getBoundingClientRect();
          return day.right <= month.left + 1 && day.top === month.top;
        });
      rec("The hold date keeps its day beside the month in RTL", ordered);
    }
    if (width === 320 || width === 390) await view(p, "retention-" + width, true);
  }
  await snap("hold");
  await value("Reason to release", "Review completed");
  await field("I confirm disposal").check();
  await save("Release hold", "Legal hold released.");
  rec("Release has a reason and a timestamp", (await state()).holds[0].released_at);
  await nav("Support");
  await notice("No support grants on this page.");
  await nav("Audit");
  await nav("Prepare export");
  await button(p, "Download JSON").waitFor();
  const json = JSON.parse((await verifyDownload("Download JSON")).toString());
  rec(
    "JSON contains a versioned policy event",
    json.events.some((e) => e.action === "controls.profile" && e.policy_version === 1),
  );
  await p.reload();
  await title(p).waitFor();
  await nav("Audit");
  await nav("Recover pending export");
  const replay = JSON.parse((await verifyDownload("Download JSON")).toString());
  rec("Pending export reopens with identical bytes", JSON.stringify(json) === JSON.stringify(replay));
  const csv = await verifyDownload("Download CSV");
  rec("CSV contains legal hold events", csv.includes("controls.release_hold"));
  await snap("audit");
  await field("I verified receipt").check();
  await save("Acknowledge receipt", "Audit delivery acknowledged.");
  rec(
    "Server clears acknowledged delivery",
    (await req(p, "tenant-controls/administration")).data.pending === null,
  );
  const deputy = await open(team.deputy);
  await go(deputy);
  await deputy.getByText("Policy summary", { exact: true }).waitFor();
  rec("Non-owner administrator cannot alter policy", (await button(deputy, "Save policy").count()) === 0);
  await view(deputy, "deputy");
  await deputy.close();
  const viewer = await open(team.viewer, 390, 800);
  await viewer.goto(url);
  await viewer.getByText("Administrator access required", { exact: true }).waitFor();
  rec(
    "Viewer sees no policy and has no API access",
    (await button(viewer, "Save policy").count()) === 0 &&
      (await req(viewer, "tenant-controls")).status === 403,
  );
  await view(viewer, "viewer");
  await viewer.close();
  if (process.env.CONTROLS_VAULT_FIXTURE === "1") {
    const stored = await state(),
      entry = stored.profile.inventory[0];
    const inventory = stored.inventory.map(({ kind }) => ({ ...entry, kind }));
    const seeded = await req(p, "tenant-controls/profile", "PUT", {
      command_id: randomUUID(),
      expected_version: stored.version,
      profile: { ...stored.profile, inventory },
    });
    rec(
      "Complete synthetic inventory permits a vault fixture",
      seeded.status === 200 && !seeded.data.blockers.length,
    );
    await go();
    await nav("Encrypted files");
    await notice("Choose a restricted upload policy to store or download encrypted files.");
    rec("The standard policy never offers an encrypted upload", (await field("Original file").count()) === 0);
    await nav("Profile");
    await field("Upload policy").selectOption("restricted");
    await field("I reviewed how").check();
    await save("Save policy", "Organization policy saved.");
    await nav("Encrypted files");
    await field("Original file").setInputFiles({
      name: "empty.bin",
      mimeType: "application/octet-stream",
      buffer: Buffer.alloc(0),
    });
    rec("Empty input cannot be sent", await button(p, "Store encrypted file").isDisabled());
    const payload = Buffer.from("Encrypted receipt for a synthetic handoff. 試験");
    await field("Original file").setInputFiles({
      name: "example.bin",
      mimeType: "application/octet-stream",
      buffer: payload,
    });
    await save("Store encrypted file", "Encrypted file stored. The digest matches the selected file.");
    await notice(createHash("sha256").update(payload).digest("hex"));
    const retrieved = await verifyDownload("Verify and download");
    rec("Downloaded original matches synthetic bytes", retrieved.equals(payload));
    await nav("Check disposal");
    await notice("Retained · Backup disposal unverified");
    rec("Unexpired ciphertext cannot be disposed", (await button(p, "Dispose of stored file").count()) === 0);
    await snap("receipt");
    await noClip(p, 320);
    await view(p, "receipt-320", true);
    await nav("Profile");
    await field("Upload policy").selectOption("standard");
    await field("I reviewed how").check();
    await save("Save policy", "Organization policy saved.");
    await nav("Encrypted files");
    await notice(createHash("sha256").update(payload).digest("hex"));
    await snap("standard-receipt");
    rec(
      "Standard policy keeps the receipt and withholds the original",
      (await button(p, "Verify and download").count()) === 0 &&
        (await field("Original file").count()) === 0 &&
        (await button(p, "Check disposal").isEnabled()),
    );
    await nav("Profile");
    await field("Upload policy").selectOption("restricted");
    await field("I reviewed how").check();
    await save("Save policy", "Organization policy saved.");
    await nav("Encrypted files");
    const original = await verifyDownload("Verify and download");
    rec("Restoring the restricted policy returns the same original", original.equals(payload));
  } else
    console.log("Vault round trip not run. Requires an ephemeral deployment region and synthetic key ring.");
});
