// Local signed sessions, real API and temporary tenant keys from workspace_lab.py.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkWorkspace } from "./workspace-browser.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const original = Buffer.from("Workshop stand · 台座");
const digest = (data) => createHash("sha256").update(data).digest("hex");
const command = (version) => ({ command_id: randomUUID(), expected_version: version });
const today = (days) => new Date(Date.now() + 86400000 * days).toISOString().slice(0, 10);

await checkWorkspace(
  async ({ p, team, open, req, rec, button, view, noClip, clickFor }) => {
    const navigate = async (page) => {
      await page.goto("/app/decisions/controls");
      await button(page, "Encrypted files").click();
    };
    const totals = async (page) =>
      page.locator('dl[aria-label="Key status across all retained files"] dd').allTextContents();
    const rows = () =>
      p
        .locator('dl[aria-label="Key status across all retained files"] > div')
        .evaluateAll((items) => new Set(items.map((entry) => entry.getBoundingClientRect().top)).size);
    const receipt = (page, data) => page.locator("article").filter({ hasText: digest(data) });
    const download = async () => {
      const [file] = await Promise.all([
        p.waitForEvent("download"),
        button(p, "Verify and download").click(),
      ]);
      return readFileSync(await file.path());
    };
    const list = async () => (await req(p, "tenant-controls/objects")).data.items;
    const previous = async () => (await list()).find((row) => row.id === "stand");
    const review = async () => {
      const summary = p.getByText("Move to the current key", { exact: true });
      await summary.focus();
      await p.keyboard.press("Enter");
      await button(p, "Re-encrypt file").waitFor();
    };

    await p.goto("/app/decisions/controls");
    const blank = await req(p, "tenant-controls");
    rec("Fresh workspace begins without a policy", blank.status === 200 && blank.data.version === 0);
    const inventory = blank.data.inventory.map(({ kind }) => ({
      kind,
      processor: "Offline lab · 東京",
      classification: "Synthetic",
      region: "fixture-east",
      key_owner: "Local test operator",
      access: "Workshop admins",
      disposal: "Local fixture cleanup",
      contract_ref: "demo",
      evidence_date: today(-1),
      valid_until: today(14),
      decision: "allowed",
    }));
    const policy = await req(p, "tenant-controls/profile", "PUT", {
      ...command(0),
      profile: {
        legal_owner_id: team.owner.id,
        region: "fixture-east",
        mode: "restricted",
        inventory,
        versions: { web: "lab", api: "lab", worker: "lab", schema: "lab" },
      },
    });
    rec(
      "Missing backup retention blocks intake",
      policy.status === 200 && policy.data.blockers.includes("retention:backups"),
    );
    const ready = await req(p, "tenant-controls/retention", "PUT", {
      ...command(1),
      rules: [
        { data_class: "originals", days: 30 },
        { data_class: "backups", days: 90, method: "provider_disposal" },
      ],
    });
    rec("Restricted region and retention agree", ready.status === 200 && !ready.data.blockers.length);
    await navigate(p);
    await p.getByText("No receipts on this page.").waitFor();
    rec("Empty key counts are zero", (await totals(p)).join() === "0,0,0,0");
    await view(p, "empty", true);
    const file = p.getByLabel("Original file");
    await file.setInputFiles({
      name: "台座-رف-" + "workshop-stand-".repeat(10) + ".bin",
      mimeType: "application/octet-stream",
      buffer: Buffer.alloc(4 * 1024 * 1024 + 1),
    });
    await p.getByText("Choose a nonempty file up to 4 MiB.").waitFor();
    rec(
      "Oversized original stops before storage",
      (await button(p, "Store encrypted file").isDisabled()) && (await list()).length === 0,
    );
    await noClip(p, 320);
    await view(p, "oversized-320", true);
    await noClip(p, 1280);
    await button(p, "Refresh").click();
    await button(p, "Discard changes").click();
    await p.getByText("No receipts on this page.").waitFor();

    execFileSync(
      process.env.PYTHON || path.join(root, "backend/.venv/bin/python"),
      ["../scripts/enterprise/location_lab.py"],
      {
        cwd: path.join(root, "backend"),
        env: {
          ...process.env,
          PYTHONPATH: [".", process.env.PYTHONPATH].filter(Boolean).join(path.delimiter),
        },
      },
    );
    await button(p, "Refresh").click();
    await receipt(p, original).waitFor();
    const unavailable = receipt(p, "Offline demo shelf");
    await unavailable.getByText(/key for this file is unavailable/).waitFor();
    rec(
      "A missing key has no download or renewal",
      (await unavailable.getByRole("button").count()) === 1 &&
        (await unavailable.getByText("Check disposal").isVisible()) &&
        !(await unavailable.locator("summary").count()),
    );
    rec("Earlier and unavailable keys are counted separately", (await totals(p)).join() === "0,1,1,0");
    rec(
      "The regional readiness label names the current upload key",
      await p.getByText("Current upload key for this region", { exact: true }).isVisible(),
    );
    const initial = await previous();
    rec(
      "Original digest matches before renewal",
      (await download()).equals(original) && initial.sha256 === digest(original),
    );
    await view(p, "earlier", true);

    const deputy = await open(team.deputy);
    await navigate(deputy);
    await receipt(deputy, original)
      .getByText(/Only the legal owner/)
      .waitFor();
    rec(
      "Other administrator sees the file without a renewal action",
      (await button(deputy, "Verify and download").isVisible()) &&
        !(await deputy.getByText("Move to the current key").count()),
    );
    await view(deputy, "administrator", true);
    await deputy.close();

    await review();
    await button(p, "Re-encrypt file").click();
    rec(
      "Reviewing the digest is required",
      (await previous()).key_status === "previous" &&
        (await p.getByLabel("I reviewed the digest").evaluate((node) => !node.validity.valid)),
    );
    await p.keyboard.press("Escape");
    await noClip(p, 1280);
    rec("Four key counts share one desktop row", (await rows()) === 1);
    await view(p, "review", true);
    await noClip(p, 320, "rtl");
    rec("Key counts fit two rows on a narrow screen", (await rows()) === 2);
    await view(p, "review-320", true);
    await noClip(p, 1280);
    await p.getByLabel("I reviewed the digest").check();
    const held = await req(p, "tenant-controls/holds", "POST", {
      ...command(2),
      reason: "Preserve this synthetic stand",
      resource: initial.sha256,
    });
    rec("Hold recorded during review", held.status === 200);
    await clickFor(p, "Re-encrypt file", "/stand/encryption", 409, "PUT");
    rec("A new hold stops an open confirmation", (await previous()).rotation_target === null);
    await button(p, "Refresh").click();
    await button(p, "Discard changes").click();
    await p.getByText(/legal hold prevents changing/).waitFor();
    rec("Held file remains readable", (await download()).equals(original));
    await view(p, "held", true);
    const released = await req(p, "tenant-controls/holds/" + held.data.holds[0].id + "/release", "POST", {
      ...command(3),
      reason: "End the local test hold",
    });
    rec("Owner releases only the synthetic hold", released.status === 200);
    await button(p, "Refresh").click();
    await review();
    await p.getByLabel("I reviewed the digest").check();
    await clickFor(p, "Re-encrypt file", "/stand/encryption", 200, "PUT");
    await p.getByText("File re-encrypted. The digest, region and retention date are unchanged.").waitFor();
    await p.getByText("Uses the current key.").waitFor();
    const renewed = await previous();
    rec(
      "Current key protects the same stored file",
      renewed.key_status === "current" &&
        ["id", "sha256", "region", "created_at", "policy_version"].every(
          (field) => renewed[field] === initial[field],
        ),
    );
    rec("A missing key stays separate after renewal", (await totals(p)).join() === "1,0,1,0");
    rec("Renewed download matches the original bytes", (await download()).equals(original));
    await view(p, "renewed", true);
    await noClip(p, 320);
    await view(p, "renewed-320", true);
  },
  { practice: true },
);
