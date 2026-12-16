export async function approvedUse(workspace) {
  const { p, team, rec, open, req, tube, button, by, tubeBytes } = workspace;
  const field = (page, name) =>
    page
      .locator('form [name="' + name + '"]')
      .filter({ visible: true })
      .first();
  const put = async (page, obj) => {
    for (const [key, val] of Object.entries(obj)) await field(page, key).fill(val);
  };
  await p.goto("/app/check");
  await by(p, "Choose a CAD file to check").setInputFiles({
    name: "ring.stl",
    mimeType: "model/stl",
    buffer: tubeBytes,
  });
  const [cost] = await Promise.all([
    p.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/proxy/validate/cost"), {
      timeout: 120000,
    }),
    button(p, "Check it").click(),
  ]);
  rec("Cost run received", cost.ok());
  await p.locator("section.prog").getByRole("heading", { name: "Checked", exact: true }).waitFor();
  const post = async (page, path, body, code = 201) => {
    const res = await req(page, path, "POST", { command_id: crypto.randomUUID(), expected_version: 1, ...body });
    if (res.status !== code) console.log(path, res.status, res.data?.detail?.toString().slice(0, 150));
    rec(path.split("/").at(-1) + " returns " + code, res.status === code);
    return res.data;
  };
  const created = await post(p, "usages", {
    expected_version: 0,
    mesh_hash: tube,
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
    program: "Service kits 025",
    site: "Plant North",
    occurrence: "007A",
    duty: "Routine repair",
    variant: "Left",
    requirements: {
      quantity: 250,
      annual_volume: 900,
      process: "cnc_3axis",
      material: "aluminum",
      grade: "6061",
      tolerance_class: "standard",
    },
  });
  const use = "usages/" + created.id;
  const seats = ["engineering", "quality", "purchasing"];
  for (const [actor, action] of [
    ["owner", "release"],
    ...seats.flatMap((k) => [
      [k, "read"],
      [k, k],
    ]),
    ["editor", "read"],
    ["editor", "write"],
    ["viewer", "read"],
  ]) {
    await post(p, use + "/grants", {
      user_id: team[actor].id,
      action,
      reason: "Independent fixture review",
      expires_at: new Date(Date.now() + 864000000).toISOString(),
    });
  }
  const result = await post(p, use + "/decisions", { rerun: true });
  const peers = await Promise.all(seats.map((role) => open(team[role])));
  await Promise.all(
    seats.map((seat, i) =>
      post(
        peers[i],
        use + "/decisions/" + result.id + "/reviews",
        { seat, action: "approve", snapshot_hash: result.snapshot_hash, reason: "Reviewed the scoped fixture" },
        200,
      ),
    ),
  );
  await Promise.all(peers.map((page) => page.context().close()));
  const approved = (await req(p, use)).data;
  rec(
    "Three independent signatures",
    approved.decision.release_ready && new Set(approved.decision.reviews.map((r) => r.actor)).size === 3,
  );
  return { approved, field, put };
}
