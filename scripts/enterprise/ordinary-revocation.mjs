// Two tabs share the same member session. Only the read grant is revoked.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { approvedUse } from "./approved-use.mjs";
import { checkWorkspace } from "./workspace-browser.mjs";

const part = "Linked-Bin-X17";
const savedRow = { title: "Linked stock 73", price: "83652.17", cents: 8365217 };
const draftRow = { title: "Unsaved stock 61", price: "91743.29", cents: 9174329 };
const markers = [part, ...[savedRow, draftRow].flatMap(({ title, price, cents }) => [title, price, String(cents)])];
const list = "planning/scenarios";

function hasMarker(values) {
  // Inspect hidden controls and edited properties too. CSS visibility alone is insufficient.
  const controls = Array.from(document.querySelectorAll("input,select,option,textarea"), (el) => el.value);
  const contents = [document.body.innerHTML, document.body.textContent, ...controls].join("\n").replaceAll(",", "");
  return values.some((s) => contents.includes(s));
}

await checkWorkspace(async (workspace) => {
  const { p, req, tube, rec, team, open, button, view, section, by, clickFor, noClip } = workspace;
  const { approved } = await approvedUse(workspace);
  const use = await req(p, "usages", "POST", {
    command_id: crypto.randomUUID(), expected_version: 0, mesh_hash: tube,
    design: {
      source: "Planning fixtures", part_number: part, revision: "C", iteration: "1",
      representation: "stl", units: "mm", lifecycle: "released", evidence: "Synthetic drawing C",
    },
    site: "Warehouse 65", program: "Stock study 53", occurrence: "J1", duty: "label holder", variant: "Left",
    requirements: { quantity: 4, process: "cnc_3axis", material: "aluminum", grade: "6061" },
  });
  rec("The same part has an independent planning reference", use.status === 201 && use.data.id !== approved.id);
  const ref = "usages/" + use.data.id;
  const grant = {};
  for (const action of ["read", "write"]) {
    const result = await req(p, ref + "/grants", "POST", {
      command_id: crypto.randomUUID(), expected_version: 1, user_id: team.engineering.id,
      action, reason: "Synthetic planning reassignment", expires_at: new Date(Date.now() + 864000000).toISOString(),
    });
    rec("Member receives " + action, result.status === 201 && !!result.data.id);
    grant[action] = result.data.id;
  }
  const draft = await open(team.engineering, 1440, 940);
  const record = await draft.context().newPage();
  record.setDefaultTimeout(30000);

  async function preview(page, row) {
    await page.goto("/app/decisions/planning?new=spares&usage=" + use.data.id);
    const form = page.getByRole("form", { name: "New simulation" });
    const fields = {
      title: row.title, part, revision: "C", site: "Warehouse 65", duty: "label holder", geometry: tube,
      commodity: "plate", on_hand: 8, reserved: 3, review_day: 0, station: "Cut", quantity: 4, currency: "USD",
      movement_id: "Job", movement_type: "issue", movement_day: 2, movement_units: 7,
      confirmed: "yes", price: row.price,
    };
    for (const [key, value] of Object.entries(fields)) {
      const field = form.locator('[name="' + key + '"]');
      if (await field.evaluate((el) => el.tagName === "SELECT")) await field.selectOption(String(value));
      else await field.fill(String(value));
    }
    const result = await clickFor(page, "Preview simulation", "/planning/preview");
    await button(page, "Save scenario").waitFor();
    await page.getByRole("heading", { name: row.title, exact: true }).waitFor();
    rec(row.title + " uses this reference and price without a supplier",
      result.usage_id === use.data.id && result.usage_version === 1 && result.inputs.spares.source === null
      && result.inputs.spares.cost.price_cents === row.cents && result.report.status === "hold"
      && await by(page, "Scenario name").inputValue() === row.title);
    assert.deepEqual(result.report.sector.first_shortage, { day: 2, units: 2 });
    return result;
  }

  async function returnTo(page, label, width) {
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "GET" && new URL(r.url()).pathname.endsWith("/" + ref)),
      (async () => {
        await page.bringToFront();
        await page.evaluate(() => window.dispatchEvent(new Event("online")));
      })(),
    ]);
    rec(label + " refresh denies the reference", response.status() === 404);
    await page.locator(".desk-problem[role=alert]").filter({
      hasText: "This record is unavailable or you no longer have access.",
    }).waitFor();
    rec(label + " clears titles, prices, reference and raw JSON from the page and form values",
      !await page.evaluate(hasMarker, markers));
    const actions = /^(Save scenario|Save new version|Run scenario|Review packet|Replay version|Download |Edit all inputs)/;
    rec(label + " removes save, replay, edit and download controls even when hidden",
      !await page.locator(".plan-layout,.plan-json,.plan-new,.plan-save,.plan-sheets,a[download]").count()
      && !await page.locator("button,a").filter({ hasText: actions }).count());
    await noClip(page, width);
    await view(page, "revocation-" + label + "-denied");
  }

  try {
    assert.deepEqual(await req(draft, "planning/examples"), { status: 200, data: [] });
    const first = await preview(record, savedRow);
    const [original, saved] = await Promise.all([
      record.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname.endsWith("/" + list)),
      clickFor(record, "Save scenario", "/" + list, 201),
    ]);
    await record.getByRole("heading", { name: "Saved version 1", exact: true }).waitFor();
    await button(record, "Save new version").waitFor();
    await section(record, "Scenario worksheets").click();
    await button(record, "Download current rows").waitFor();
    await section(record, "Capacity and cost").click();
    const price = by(record, "Assumed unit price · USD");
    await price.waitFor();
    rec("Saved version 1 exposes the entered price before reassignment",
      saved.version === 1 && saved.title === savedRow.title && saved.input_sha256 === first.input_sha256
      && saved.usage_id === use.data.id && await price.inputValue() === savedRow.price
      && await record.evaluate(hasMarker, [savedRow.price]));
    const path = list + "/" + saved.id;
    const replay = await clickFor(record, "Replay version 1", "/" + path + "/replay");
    rec("Member can replay the saved plan", replay.matches && replay.replayed_sha256 === saved.result_sha256);
    const packet = path + "/packet?version=1&review_sha256=" + saved.review_sha256;
    rec("Held assumptions cannot produce a packet even while readable", (await req(record, packet)).status === 409);
    await price.scrollIntoViewIfNeeded();
    await view(record, "revocation-saved-before");

    const ready = await preview(draft, draftRow);
    await button(draft, "Edit all inputs").click();
    const editor = draft.locator("textarea.plan-json");
    rec("The unsaved tab has its own price in the JSON editor",
      ready.input_sha256 !== first.input_sha256
      && JSON.parse(await editor.inputValue()).spares.cost.price_cents === draftRow.cents
      && await draft.evaluate(hasMarker, [String(draftRow.cents)]));
    await editor.press("Control+End");
    await view(draft, "revocation-draft-before");
    const pending = { sector: "spares", inputs: ready.inputs, usage_id: use.data.id, usage_version: 1 };
    const sheet = { ...pending, table: "movements" };
    const csv = "id,day,quantity,confirmed\nreceipt,1,999,yes\n";
    const replace = { ...sheet, source: { csv, file_sha256: createHash("sha256").update(csv).digest("hex") } };
    const exported = await req(draft, "planning/worksheet", "POST", sheet);
    const replaced = await req(draft, "planning/worksheet", "POST", replace);
    rec("Before reassignment the member can export and replace stock movements",
      exported.status === 200 && exported.data.csv.includes("Job") && replaced.status === 200
      && replaced.data.report.sector.end_balance === 1004
      && replaced.data.report.worksheets.movements.file_sha256 === replace.source.file_sha256);
    const retained = await req(p, path);
    assert.equal(retained.status, 200);
    assert.deepEqual(retained.data.inputs, first.inputs);
    assert.deepEqual((await req(record, list)).data.scenarios.map((s) => s.id), [saved.id]);
    const revoke = await req(p, ref + "/grants/" + grant.read + "/revoke", "POST", {
      command_id: crypto.randomUUID(), expected_version: 1, reason: "Reassigned",
    });
    const history = await req(p, ref + "/history");
    rec("The owner revokes only read while the write grant survives",
      revoke.status === 200 && revoke.data.id === grant.read && !!revoke.data.revoked_at && history.status === 200
      && history.data.grants.some((g) => g.id === grant.write && g.action === "write" && !g.revoked_at));
    await returnTo(draft, "draft", 390);
    await returnTo(record, "saved", 1440);

    const unaffected = await req(record, "usages/" + approved.id);
    rec("The member can still read the other use of the same geometry",
      unaffected.status === 200 && unaffected.data.id === approved.id && unaffected.data.mesh_hash === tube);
    const library = await req(record, list);
    assert.deepEqual(library, { status: 200, data: { scenarios: [] } });
    rec("The author no longer sees the linked scenario in the library", library.data.scenarios.length === 0);
    const change = { title: draftRow.title, preview_sha256: ready.input_sha256 };
    const retry = original.postDataJSON();
    assert(retry.command_id && retry.usage_id === use.data.id);
    for (const [name, route, data] of [
      ["saved scenario", path], ["version", path + "?version=1"], ["packet", packet],
      ["replay", path + "/replay?version=1", {}], ["preview", "planning/preview", pending],
      ["worksheet export", "planning/worksheet", sheet], ["worksheet replacement", "planning/worksheet", replace],
      ["original save retry", list, retry],
      ["new save", list, { ...pending, ...change, command_id: crypto.randomUUID() }],
      ["revision", path + "/revisions", { ...change, inputs: ready.inputs, usage_version: 1, expected_version: 1 }],
    ]) {
      const denied = await req(record, route, data ? "POST" : "GET", data);
      rec("Revoked author cannot access " + name,
        denied.status === 404 && (denied.data?.message ?? denied.data?.detail) === "Usage not found"
        && markers.every((s) => !JSON.stringify(denied.data).includes(s)));
    }
    assert.deepEqual(await req(p, path), retained);
    assert.deepEqual((await req(p, list)).data.scenarios.map((s) => [s.id, s.version]), [[saved.id, 1]]);
    const ownerReplay = await req(p, path + "/replay?version=1", "POST", {});
    rec("Owner retains exactly version 1 with unchanged inputs and replay",
      ownerReplay.status === 200 && ownerReplay.data.matches
      && ownerReplay.data.replayed_sha256 === saved.result_sha256);
  } catch (error) {
    await view(draft, "revocation-draft-failure").catch(() => {});
    await view(record, "revocation-saved-failure").catch(() => {});
    throw error;
  } finally {
    await draft.context().close();
  }
}, { practice: true });
