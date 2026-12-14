// Disposable signed browser, synthetic uploads and local file cleanup only.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(async ({ p, team, open, rec, req, button, tubeBytes, captureViewport }) => {
  const dialog = (page) => page.locator(".dc-dlg");
  const status = (page) => dialog(page).getByRole("status");
  const enter = async (locator) => {
    await locator.focus();
    await locator.press("Enter");
  };
  async function frame(page, name, width, rtl = false) {
    const height = width <= 390 ? 760 : 890;
    await page.setViewportSize({ width, height });
    await page.locator("html").evaluate((e, dir) => (e.dir = dir), rtl ? "rtl" : "ltr");
    const fits = await dialog(page).evaluate((el) => {
      el.scrollTop = 0;
      const rect = el.getBoundingClientRect();
      const title = el.querySelector("h2");
      const line = title.getBoundingClientRect();
      const visible = title.contains(document.elementFromPoint(line.left + line.width / 2, line.top + line.height / 2));
      return visible && rect.left >= 0 && rect.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1 &&
        [...el.querySelectorAll("p,summary,button")].every((node) => node.scrollWidth <= node.clientWidth + 1);
    });
    const size = await captureViewport(page, name);
    rec(name + " stays inside " + width + " pixels", fits && size.width === width && size.height === height);
  }

  let version = 0;
  async function change(method, path, fields) {
    const response = await req(p, "tenant-controls/" + path, method, {
      command_id: randomUUID(), expected_version: version, ...fields,
    });
    rec("Signed tenant change " + (version + 1), response.status === 200 && response.data.version === ++version);
    return response.data;
  }
  const policy = (incident_hold) =>
    change("PUT", "profile", { profile: { legal_owner_id: team.owner.id, incident_hold } });
  await policy(false);

  const orgHold = await change("POST", "holds", { reason: "Private legal review" });
  await p.goto("/app/account");
  const [blocked] = await Promise.all([
    p.waitForResponse((r) => r.url().endsWith("/orgs/current/deletion-preview")),
    enter(button(p, "Delete organization…")),
  ]);
  await p.getByRole("alert").filter({ hasText: /active hold/i }).waitFor();
  rec("A held organization has no active confirmation", blocked.status() === 409 && !(await button(p, "Delete organization").count()));
  await change("POST", "holds/" + orgHold.holds[0].id + "/release", { reason: "Review complete" });
  rec("A held preview can be checked again without reloading", await button(p, "Check again").isVisible());
  const [unblocked] = await Promise.all([
    p.waitForResponse((r) => r.url().endsWith("/orgs/current/deletion-preview")),
    enter(button(p, "Check again")),
  ]);
  await p.getByLabel(/^Type the organization's name/).waitFor();
  rec("Release allows a fresh confirmation on the same page", unblocked.ok() && await button(p, "Delete organization").isDisabled());
  await enter(button(p, "Cancel"));

  async function upload(name) {
    // Give this valid binary STL a unique header so no other journey owns the same content-addressed file.
    const bytes = Buffer.from(tubeBytes);
    bytes.write("ScaleCAD retention fixture " + randomUUID(), 0, 80, "ascii");
    const mesh = createHash("sha256").update(bytes).digest("hex");
    const source = await p.evaluate(async ({ data, name }) => {
      const file = Uint8Array.from(atob(data), (byte) => byte.charCodeAt(0));
      const form = new FormData();
      form.append("file", new Blob([file], { type: "model/stl" }), name);
      return (await fetch("/api/proxy/validate?units=mm", { method: "POST", body: form })).status;
    }, { data: bytes.toString("base64"), name });
    rec("Authenticated synthetic part stored", source === 200);
    return mesh;
  }
  const mesh = await upload("リハーサル-ملف-" + "W".repeat(96) + ".stl");
  await p.goto("/app/part/" + mesh);
  await button(p, "Delete").waitFor();
  const before = await req(p, "parts/" + mesh + "/deletion-preview");
  rec("Preview counts a live source before interruption", before.data?.can_delete && before.data.source_kept);
  await captureViewport(p, "before");
  await enter(button(p, "Delete"));
  await button(dialog(p), "Delete part").waitFor();
  await frame(p, "preview", 320);
  await p.keyboard.press("Escape");
  await dialog(p).waitFor({ state: "hidden" });
  rec("Escape restores the keyboard to the original action",
    await button(p, "Delete").evaluate((button) => document.activeElement === button));
  await p.setViewportSize({ width: 1280, height: 890 });
  const legacy = await open(team.owner);
  await legacy.goto("/app/part/" + mesh);
  await button(legacy, "Delete").waitFor();

  // The second caller stops the actual worker on its final synthetic mesh operation.
  const worker = (action) => JSON.parse(execFileSync(
    process.env.PYTHON || "python3",
    ["../scripts/enterprise/retention_fixture.py", String(team.owner.id), mesh, action],
    { cwd: fileURLToPath(new URL("../../backend/", import.meta.url)), encoding: "utf8" },
  ));
  const interrupted = worker("interrupt");
  const id = interrupted.receipt;
  rec("An interrupted part deletion preserves the exact mesh", interrupted.state === "retrying" && interrupted.mesh === mesh);
  const lookup = "data-deletions/" + id;
  const route = "**/api/proxy/" + lookup;
  await p.route(route, (r) => r.abort("failed"), { times: 1 });
  await enter(button(p, "Delete"));
  await status(p).filter({ hasText: /retry is pending/i }).waitFor();
  rec("A stale tab sees the original receipt instead of another delete", (await dialog(p).innerText()).includes(id) &&
    !(await button(dialog(p), "Delete part").count()));
  await frame(p, "interrupted", 1280);
  await button(p, "Check status").waitFor();
  rec("A failed refresh leaves an actionable status", /last known status/.test(await dialog(p).innerText()));
  await frame(p, "refresh-failed", 320);

  const held = await change("POST", "holds", { reason: "Local holder reference", resource: mesh });
  const hold = held.holds.find((row) => !row.released_at);
  const paused = worker("resume");
  rec("A late hold preserves the same receipt and stored bytes", paused.receipt === id && paused.state === "paused_hold" && paused.mesh === mesh);
  await enter(button(p, "Check status"));
  await status(p).filter({ hasText: /legal hold/i }).waitFor();
  rec("A hold is distinct from a retry", !/retry|complete|Local holder reference/i.test(await status(p).innerText()));
  await frame(p, "held", 390);
  await enter(dialog(p).locator("summary"));
  rec("Retained records and backup exceptions stay visible", /Backups/.test(await dialog(p).innerText()));
  await frame(p, "retained", 320, true);
  await enter(dialog(p).locator("summary"));

  await change("POST", "holds/" + hold.id + "/release", { reason: "End local rehearsal" });
  await policy(true);
  const restricted = worker("resume");
  rec("The incident policy keeps its own pause", restricted.state === "paused_policy" && restricted.mesh === mesh);
  await policy(false);
  const policyStatus = status(p).filter({ hasText: /policy has paused/i });
  // The incident can deny a status read as well. Reopen the last receipt when controls permit it.
  await policyStatus.or(button(p, "Check status")).first().waitFor();
  if (await button(p, "Check status").isVisible()) await enter(button(p, "Check status"));
  await policyStatus.waitFor();
  await frame(p, "policy", 1280);
  const completed = worker("resume");
  rec("Release lets the same receipt remove the mesh", completed.receipt === id && completed.mesh === null && completed.state === "complete");
  await status(p).filter({ hasText: /File cleanup is complete/ }).waitFor();
  const current = await req(p, lookup);
  rec("The signed receipt and screen agree on completion", current.data?.files?.state === "complete" &&
    current.data.completed_at && (await status(p).innerText()).includes("Backups"));
  await frame(p, "complete", 320);
  // Compatibility rendering only. Remove the new fields from this genuine signed preview.
  let oldPayload = false;
  await legacy.route("**/api/proxy/parts/" + mesh + "/deletion-preview", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    const files = json.already_deleted.files;
    oldPayload = json.already_deleted.id === id && files.state === "complete";
    delete files.state;
    delete files.final_sweep_due_at;
    await route.fulfill({ response, json });
  });
  await enter(button(legacy, "Delete"));
  await status(legacy).filter({ hasText: /does not confirm final file cleanup/i }).waitFor();
  rec("A receipt rendered without new fields makes no completion claim",
    oldPayload && !(await dialog(legacy).locator(".dc-ok").count()));
  await frame(legacy, "legacy", 390);
  await legacy.context().close();

  const other = await open(team.another);
  rec("Another tenant cannot see the receipt", (await req(other, lookup)).status === 404);
  await enter(button(dialog(p), "Done"));
  await p.waitForURL("**/app/parts");

  const second = await upload("single.stl");
  await p.setViewportSize({ width: 1280, height: 890 });
  await p.goto("/app/part/" + second);
  await enter(button(p, "Delete"));
  await enter(button(dialog(p), "Delete part"));
  await enter(button(dialog(p), "Cancel"));
  rec("Cancelling the second confirmation preserves the source",
    (await req(p, "parts/" + second + "/deletion-preview")).data?.source_kept);
  await enter(button(dialog(p), "Delete part"));
  const [response] = await Promise.all([
    p.waitForResponse((r) => r.url().endsWith("/parts/" + second) && r.request().method() === "DELETE"),
    enter(button(dialog(p), "Delete")),
  ]);
  const direct = await response.json();
  await status(p).filter({ hasText: /cleanup is complete/i }).waitFor();
  rec("Authenticated part removal displays its own confirmed receipt", direct.files.state === "complete" &&
    direct.target === second && direct.completed_at && (await dialog(p).innerText()).includes(direct.id));
  rec("The deleted upload is no longer available", (await req(p, "parts/" + second + "/deletion-preview")).data?.already_deleted?.id === direct.id);
  await frame(p, "part-removed", 1280);
  await enter(button(dialog(p), "Done"));
  await p.waitForURL("**/app/parts");

  async function closeWorkspace(page, scope, confirmation) {
    const account = scope === "account";
    const path = account ? "account" : "orgs/current";
    await page.goto(account ? "/app/account/security" : "/app/account");
    const label = account ? "Delete account" : "Delete organization";
    await enter(button(page, label + "…"));
    const edit = page.getByLabel(account ? /^Type your account's email/ : /^Type the organization's name/);
    await edit.fill("wrong");
    rec(scope + " requires its own confirmation", await button(page, label).isDisabled());
    await edit.fill(confirmation);
    const [outcome] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/" + path + "/delete") && r.request().method() === "POST"),
      enter(button(page, label)),
    ]);
    const receipt = await outcome.json();
    rec(scope + " first pass leaves an explicit pending check", outcome.status() === 200 &&
      receipt.status === "done" && receipt.files.state === "pending_sweep" &&
      !receipt.completed_at && receipt.files.final_sweep_due_at);
    await status(page).filter({ hasText: /final check/i }).waitFor();
    rec(scope + " pending does not claim full disposal", !(await dialog(page).locator(".dc-ok").count()) &&
      !/complete|gone|finished/i.test(await status(page).innerText()));
    await frame(page, scope + "-pending", account ? 390 : 1280);
    if (account) {
      rec("A closed account offers no receipt refresh", !await button(dialog(page), "Check status").count());
      const signedOut = await req(page, "account/deletion-preview");
      rec("Account closure revokes the old session", [401, 403].includes(signedOut.status));
      return;
    }
    const [read] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/data-deletions/" + receipt.id)),
      enter(button(dialog(page), "Check status")),
    ]);
    const destination = receipt.removed.now_in_org;
    const admin = await outcome.request().headerValue("x-scalecad-account-id");
    rec("Receipt refresh follows the same administrator to the workspace recorded at closure",
      read.status() === 200 && read.request().method() === "GET" && !!admin &&
      await read.request().headerValue("x-scalecad-account-id") === admin &&
      await outcome.request().headerValue("x-scalecad-workspace-id") === receipt.target &&
      !!destination && destination !== receipt.target &&
      await read.request().headerValue("x-scalecad-workspace-id") === destination);
    const current = await read.json();
    await button(dialog(page), "Check status").waitFor();
    rec("The deleting administrator can still check the pending receipt",
      current.id === receipt.id && current.target === receipt.target && current.scope === scope &&
      current.files.state === "pending_sweep" && !current.completed_at &&
      !await dialog(page).getByRole("alert").count() && /final check/i.test(await status(page).innerText()));
    await frame(page, "organization-refreshed", 320, true);
  }
  const editor = await open(team.editor);
  rec("Other member signed in before closure", (await req(editor, "account/deletion-preview")).status === 200);
  await closeWorkspace(p, "organization", "Workshop · owner");
  const ended = await req(editor, "account/deletion-preview");
  rec("Organization closure revokes the other member's session", [401, 403].includes(ended.status));
  await closeWorkspace(await open(team.outside), "account", team.outside.email);
});
