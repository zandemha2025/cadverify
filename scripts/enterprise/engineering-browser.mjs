// Local-only signed V4 journey using actual STL exports and two different unit declarations.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(async ({ p, team, open, rec, req, view, clickFor, button, noClip, dir }) => {
  const parts = JSON.parse(
    execFileSync(
      process.env.PYTHON || "python3",
      [
        "-c",
        `
import base64, json, trimesh
left = trimesh.creation.box(extents=[1,1,2])
right = trimesh.creation.box(extents=[3,2,1]).apply_translation([5,0,0])
previous = trimesh.creation.box(extents=[80,60,15])
opened = previous.copy()
opened.update_faces(list(range(11)))
print(json.dumps([base64.b64encode(m.export(file_type="stl")).decode() for m in (previous,left+right,opened)]))
`,
      ],
      { encoding: "utf8" },
    ),
  );
  const command = (values, version = 1) => ({
    command_id: crypto.randomUUID(),
    expected_version: version,
    ...values,
  });
  const create = async (path, body) => {
    let res = await req(p, path, "POST", body);
    if (res.status === 429 && res.data?.code === "org_at_capacity") {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      res = await req(p, path, "POST", body);
      rec("Retrying the same command after the capacity limit creates the record", res.status === 201 && res.data?.id);
    }
    rec(path.split("/").at(-1) + " created", res.status === 201);
    return res.data;
  };
  const route = (page, id) => page.goto("/app/decisions?usage=" + id);
  const review = async (page, id) => {
    await route(page, id);
    await button(page, "Engineering").click();
    await page.getByRole("heading", { name: "Dimensional exceptions" }).waitFor();
  };
  const field = (name) => p.locator('.desk [name="' + name + '"]').first();
  const ids = [];
  for (const [i, data] of parts.entries()) {
    const revision = ["A", "B", "C"][i];
    const units = i === 1 ? "inch" : "mm";
    const hash = createHash("sha256").update(Buffer.from(data, "base64")).digest("hex");
    const status = await p.evaluate(
      async (payload) => {
        const sample = Uint8Array.from(atob(payload.data), (x) => x.charCodeAt(0));
        const form = new FormData();
        form.append("file", new Blob([sample], { type: "model/stl" }), "sample-" + payload.revision + ".stl");
        return (await fetch("/api/proxy/validate?units=" + payload.units, { method: "POST", body: form })).status;
      },
      { data, units, revision },
    );
    rec("Source " + revision + " saved, status " + status, status === 200);
    const row = await create(
      "usages",
      command(
        {
          mesh_hash: hash,
          site: "North",
          program: "Synthetic fixture",
          occurrence: "A09",
          duty: "Indoor service",
          variant: "Left",
          design: {
            source: "Drawing library",
            part_number: "DEMO-17",
            revision,
            iteration: "1",
            representation: "stl",
            units,
            lifecycle: "released",
            evidence: "Example revision " + revision,
          },
          requirements: { material: "aluminum", quantity: 5, process: "cnc_3axis" },
        },
        0,
      ),
    );
    ids.push(row.id);
  }
  const [a, b, c] = ids;
  const rule = { limit: "2.5", axis: "X", unit: "inch", uncertainty: "0.01", reference: "Drawing A" };
  await create("engineering/" + a + "/checks", command({ rule, expected_latest: null }));
  for (const [member, action] of [
    ["engineering", "read"],
    ["engineering", "engineering"],
    ["viewer", "read"],
  ])
    await create(
      "usages/" + b + "/grants",
      command({
        action,
        user_id: team[member].id,
        reason: "Synthetic drawing exercise",
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      }),
    );
  await p.goto("/app/decisions");
  const entry = p.locator("[data-entry]").filter({ hasText: /Rev B/ }).first();
  await entry.click();
  await p.waitForURL((url) => url.searchParams.get("usage") === b);
  await button(p, "Engineering").click();
  await button(p, "Check dimensions").waitFor();
  await view(p, "empty");
  rec("Blank uncertainty cannot be submitted", !(await field("uncertainty").evaluate((e) => e.form.checkValidity())));
  await field("limit").fill(rule.limit);
  await field("uncertainty").fill(rule.uncertainty);
  const reference = "Drawing B · 検査 · التصنيع · " + "Vorrichtungsgrenzwert".repeat(6);
  await field("reference").fill(reference);
  const result = await clickFor(p, "Check dimensions", "/checks", 201);
  rec(
    "Correct converted measurement",
    result.snapshot.usage_id === b &&
      isDeepStrictEqual(result.snapshot.rule, { ...rule, reference }) &&
      result.snapshot.bodies.length === 2 &&
      result.snapshot.bodies.every((body) => /^[a-f0-9]{64}$/.test(body.id)) &&
      result.snapshot.bodies[1].span_mm === "76.2" &&
      result.snapshot.verdict === "exceeds",
  );
  await button(p, "Isolate body 2").waitFor();
  const [mesh] = await Promise.all([
    p.waitForResponse((r) => r.url().includes("/bodies/") && r.url().includes(".glb")),
    button(p, "Isolate body 2").click(),
  ]);
  // Chromium can discard the renderer's binary response. Read the same URL
  // using the document's session and verify the actual GLB header and length.
  const validBody = await p.evaluate(async (url) => {
    if (new URL(url).origin !== location.origin) return false;
    const response = await fetch(url, { cache: "no-store" });
    const bytes = await response.arrayBuffer();
    if (!response.ok || bytes.byteLength < 20) return false;
    const header = new DataView(bytes);
    return (
      header.getUint32(0, true) === 0x46546c67 &&
      header.getUint32(4, true) === 2 &&
      header.getUint32(8, true) === bytes.byteLength
    );
  }, mesh.url());
  rec("Isolated GLB in the browser", mesh.status() === 200 && validBody);
  await p.locator(".desk-geometry[data-render=ready] canvas").waitFor();
  await button(p, "Show finding").click();
  const marker = p.locator(".desk-geometry .v4-pin:not(.hid)").first();
  await marker.waitFor();
  const bubble = await marker.boundingBox();
  rec(
    "Body marker stays compact on the selected face",
    bubble && bubble.width >= 20 && bubble.height <= 32 && (await marker.innerText()) === "2",
  );
  await p.getByText("Body 2 · X span 76.2 mm", { exact: true }).first().waitFor();
  await view(p, "isolated");
  await button(p, "Show all bodies").click();
  await p.locator(".desk select").filter({ hasText: /Rev A/ }).selectOption(a);
  await p.getByText("80 mm", { exact: true }).waitFor();
  await view(p, "comparison", true);
  const [download] = await Promise.all([
    p.waitForEvent("download"),
    button(p, "Save calculation JSON").first().click(),
  ]);
  await download.saveAs(dir + "/sample.json");
  const replay = fileURLToPath(new URL("../../backend/src/services/engineering_geometry.py", import.meta.url));
  const replayFile = (digest) =>
    spawnSync(process.env.PYTHON || "python3", [replay, dir + "/sample.json", "--sha256", digest], {
      encoding: "utf8",
    });
  const valid = replayFile(result.sha256);
  rec("Downloaded bounds replay independently", valid.status === 0 && valid.stdout.includes("2 bodies. exceeds"));
  rec("Wrong trusted digest refused", replayFile("f".repeat(64)).status === 1);
  for (const width of [320, 390, 768, 1280, 1440]) await noClip(p, width, width === 390 ? "rtl" : "ltr");
  await noClip(p, 320);
  await button(p, "Isolate body 2").click();
  await p.locator(".desk-geometry[data-render=ready] canvas").waitFor();
  await button(p, "Show finding").click();
  await marker.waitFor();
  const dimensions = await p.locator(".engineering-notice").boundingBox();
  const title = await p.locator(".desk-record-head").boundingBox();
  rec(
    "Mobile measurement visible alongside isolated body",
    dimensions && title && dimensions.y >= title.y + title.height && dimensions.y + dimensions.height < 770,
  );
  await view(p, "mobile");
  await button(p, "Back to details").click();
  await noClip(p, 1280);
  const configure = async () => p.locator("summary").filter({ hasText: "Reviewer and duty conditions" }).click();
  await configure();
  await field("seat").selectOption({ index: 1 });
  const assigned = await clickFor(p, "Assign reviewer", "/assign");
  rec("Queue assignee changed", assigned.version === 2 && assigned.assignee === team.engineering.id);
  await p.getByText(/No current measurement/).waitFor();
  const check = await clickFor(p, "Recheck dimensions", "/checks", 201);
  rec(
    "Recheck preserves measured body and rule",
    check.id !== result.id &&
      check.current === true &&
      check.replayed === true &&
      check.snapshot.usage_id === b &&
      check.snapshot.version === 2 &&
      isDeepStrictEqual(check.snapshot.rule, result.snapshot.rule) &&
      isDeepStrictEqual(check.snapshot.bodies, result.snapshot.bodies),
  );
  await button(p, "Isolate body 2").waitFor();
  await configure();
  await field("medium").fill("Dry air");
  const update = await clickFor(p, "Update duty conditions", "/usages/" + b, 200, "PATCH");
  rec("Duty conditions became a versioned input", update.requirements.service_environment.medium === "Dry air");
  await p.getByText(/No current measurement/).waitFor();
  rec("Previous 3D overlay removed", !(await button(p, "Isolate body 2").count()));
  await p.locator("summary").filter({ hasText: "Check 1" }).first().click();
  await p
    .locator("details[open]")
    .getByText(/Arithmetic reproduced/)
    .first()
    .waitFor();
  await view(p, "historical", true);
  const again = await clickFor(p, "Recheck dimensions", "/checks", 201);
  rec("New result names current duty condition", again.snapshot.environment.medium === "Dry air");
  const viewer = await open(team.viewer, 390, 840);
  await review(viewer, b);
  rec(
    "Unrelated revisions and edits unavailable",
    !(await button(viewer, "Recheck dimensions").count()) &&
      !(await viewer.locator("select").filter({ hasText: /Rev A/ }).count()),
  );
  await view(viewer, "reader");
  await viewer.context().close();
  await review(p, c);
  await field("limit").fill("90");
  await field("uncertainty").fill("0.5");
  await field("reference").fill("Drawing C");
  const bad = await clickFor(p, "Check dimensions", "/checks", 201);
  await p
    .getByText(/Unsupported geometry/)
    .first()
    .waitFor();
  rec(
    "Open shell has no apparent result",
    bad.snapshot.verdict === "unsupported" &&
      !bad.snapshot.bodies.length &&
      !(await button(p, "Isolate body 1").count()),
  );
  await view(p, "unsupported");
});
