// Build an independently approved decision through the signed-in workspace.
export async function approveDrawing(workspace) {
  const { p, rec, team, open, button, by, link, txt, view, req, tubeBytes, tube } = workspace;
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
  rec("Local CAD run saved", cost.ok());
  await p.locator("section.prog").getByRole("heading", { name: "Checked", exact: true }).waitFor();
  await p.goto("/app/decisions");
  await txt(p, "No decisions waiting").waitFor();
  await view(p, "empty");
  const pathQ = "/app/decisions";
  const h = (p, s) => p.getByRole("heading", { name: s, exact: true }),
    summary = (p, s) => p.locator("summary").filter({ hasText: s }),
    field = (p, s) =>
      p
        .locator('form [name="' + s + '"]')
        .filter({ visible: true })
        .first(),
    choose = (p, s, v) => field(p, s).selectOption(v);
  const put = async (p, fields) => {
    for (const [n, v] of Object.entries(fields)) {
      const l = field(p, n);
      if ((await l.evaluate((e) => e.tagName)) === "SELECT") await l.selectOption(v);
      else await l.fill(v);
    }
  };
  const clickWait = async (p, buttonId, match, expected = 200, method = "POST") => {
    const [r] = await Promise.all([
      p.waitForResponse(
        (r) =>
          r.url().includes("/api/proxy/") && match.test(new URL(r.url()).pathname) && r.request().method() === method,
      ),
      button(p, buttonId).click(),
    ]);
    if (r.status() !== expected) console.log("unexpected " + r.status(), (await r.text()).slice(0, 215));
    rec(buttonId + " " + method + " " + expected, r.status() === expected);
    return await r.json();
  };
  const loc = (id) => pathQ + "?usage=" + id,
    route = (p, id) => p.goto(loc(id));
  const ready = async (p, id) => {
    await route(p, id);
    await button(p, "History").waitFor();
  };
  const current = async (p, id) => (await req(p, "usages/" + id)).data;
  const assertGeom = async (p) => {
    await p.locator(".desk-geometry[data-render=ready] canvas").waitFor({ timeout: 18000 });
    rec("live CAD canvas", (await p.locator(".desk-geometry canvas").boundingBox()).width > 130);
  };
  const assign = async (p, n, role, days = 9) => {
    await button(p, "Access").click();
    await field(p, "subject").waitFor();
    const val = new Date(Date.now() + days * 86400000).toISOString().slice(0, 16);
    await put(p, {
      subject: String(team[n]?.id ?? n),
      action: role,
      expires_at: val,
      reason: "Pilot " + role + " for " + n,
    });
    const grant = await clickWait(p, "Grant permission", /\/grants$/, 201);
    await p.locator(".desk [role=status].desk-note").waitFor();
    return grant;
  };
  const defaults = {
    program: "Service kits 025",
    site: "Plant North",
    occurrence: "007A",
    duty: "Routine repair",
    variant: "Left",
    quantity: "250",
    process: "cnc_3axis",
    material: "aluminum",
    tolerance_class: "standard",
    grade: "6061",
    annual_volume: "900",
    due_date: "2027-04-03",
  };
  const makeUse = async (p, fields = defaults, copy = false) => {
    if (!copy) {
      await p.goto(pathQ);
      await link(p, "Register a use").click();
      await p.locator("select option[value='" + tube + "']").waitFor({ state: "attached" });
      await p.locator("select").first().selectOption(tube);
      await put(p, {
        part_number: "00017",
        revision: "B",
        iteration: "01",
        source: "Drawing library",
        evidence: "Drawing B-07",
        units: "mm",
        lifecycle: "released",
      });
    } else {
      await button(p, "Requirements").click();
      await button(p, "Add another use").click();
    }
    await p.locator(".desk-warning").waitFor();
    await put(p, fields);
    await p.getByRole("checkbox", { name: /I checked the source/ }).check();
    let row = await clickWait(p, "Register use", /\/usages$/, 201);
    await button(p, "History").waitFor();
    return row;
  };
  const uses = async (p) => (await req(p, "usages")).data.items;
  const findUse = async (p, site = defaults.site) => (await uses(p)).find((x) => x.site === site);
  const safe = async (p, what) => {
    const stats = await p.evaluate(() => ({
      vw: innerWidth,
      width: document.documentElement.scrollWidth,
      clipped: [
        ...document.querySelectorAll(
          ".desk h1,.desk h2,.desk .btn,.desk .desk-row span,.desk .desk-label, .desk :is(b,dd,small,strong,code)",
        ),
      ]
        .filter((e) => e.clientWidth && e.scrollWidth > e.clientWidth + 1)
        .map((e) => e.tagName + "." + e.className)
        .slice(0, 5),
    }));
    if (stats.width > stats.vw || stats.clipped.length) console.log(stats);
    rec(what + " fits at " + stats.vw, stats.width <= stats.vw && !stats.clipped.length);
  };

  // Two sites share exactly one drawing.
  {
    const a = (await findUse(p)) ?? (await makeUse(p));
    await ready(p, a.id);
    rec(
      "Identified site, drawing and version",
      a.mesh_hash === tube && a.site === defaults.site && a.design.part_number === "00017" && a.status === "draft",
    );
    await assertGeom(p);
    await safe(p, "draft");
    await view(p, "draft");
    const decision = await clickWait(p, "Calculate this use", /\/decisions$/, 201);
    await txt(p, "Independent reviews").waitFor();
    await assertGeom(p);
    console.log("geometry calculated", decision.status, decision.blockers, decision.estimate);
    rec(
      "cost held for three seats",
      decision.estimate?.quantity === 250 &&
        decision.missing_seats.length === 3 &&
        !decision.release_ready &&
        decision.estimate.unit_cost_usd > 0,
    );
    await view(p, "estimate");
    await button(p, "Requirements").click();
    await view(p, "requirements");
    const b = await makeUse(p, { ...defaults, site: "مصنع غرب · 北京二号", quantity: "120", duty: "Spare" }, true);
    rec(
      "same CAD, separate duties",
      a.id !== b.id &&
        a.design_id === b.design_id &&
        a.mesh_hash === b.mesh_hash &&
        b.requirements.quantity === 120 &&
        (await current(p, a.id)).requirements.quantity === 250,
    );
    await p.goto(pathQ);
    await p.locator("[data-entry]").first().waitFor();
    await view(p, "queue");
    rec("two uses", (await uses(p)).length === 2);
  }

  // Three people review the same snapshot at the same time.
  {
    const a = await findUse(p),
      cid = a.id;
    await ready(p, cid);
    const names = ["engineering", "quality", "purchasing"];
    const grants = (await req(p, "usages/" + cid + "/history")).data.grants;
    for (const [name, role] of [
      ...names.flatMap((n) => [
        [n, "read"],
        [n, n],
      ]),
      ["viewer", "read"],
      ["editor", "read"],
      ["editor", "write"],
      [a.owner, "release"],
    ]) {
      if (!grants.some((g) => !g.revoked_at && g.user_id === (team[name]?.id ?? name) && g.action === role)) {
        await assign(p, name, role);
      }
    }
    await view(p, "admin-grants");
    const outsider = await open(team.outside);
    await route(outsider, cid);
    await outsider.locator(".desk [role=alert]").waitFor();
    rec(
      "unrelated tenant sees no record",
      (await uses(outsider)).length === 0 && !(await outsider.locator(".desk").innerText()).includes("00017"),
    );
    rec(
      "other tenant denied source",
      (await req(outsider, "usages/" + cid + "/source?expected_version=1")).status === 404,
    );
    await view(outsider, "not-found");
    await outsider.context().close();
    const v = await open(team.viewer, 390, 844);
    await ready(v, cid);
    await v.locator(".desk .desk-note").filter({ hasText: "Read only" }).waitFor();
    rec(
      "viewer scope and contact",
      (await uses(v)).length === 1 &&
        (await v.locator(".desk").innerText()).includes("Proof owner") &&
        (await button(v, "Access").count()) === 0 &&
        (await button(v, "Recalculate this use").count()) === 0 &&
        (await summary(v, "Review as").count()) === 0,
    );
    await view(v, "viewer");
    await button(v, "View geometry").click();
    await assertGeom(v);
    await view(v, "viewer-3d");
    await button(v, "Back to details").click();
    await button(v, "Requirements").click();
    rec("No edit control for viewer", (await button(v, "Edit requirements").count()) === 0);
    for (const width of [320, 390, 768, 1280, 1440]) {
      await v.setViewportSize({ width, height: 850 });
      await safe(v, "details");
      await button(v, "Decision").click();
      await safe(v, "decision");
      await view(v, "read-" + width);
      await button(v, "Requirements").click();
    }
    await v.context().close();
    await button(p, "Decision").click();
    const shot = await Promise.all(
      names.map(async (role) => {
        const peer = await open(team[role]);
        await ready(peer, cid);
        rec("one seat for " + role, (await current(peer, cid)).permissions.includes(role));
        rec("one usage for " + role, (await uses(peer)).length === 1);
        const form = summary(peer, "Review as " + role);
        await form.click();
        await peer.locator("form.desk-form select").filter({ visible: true }).first().selectOption("approve");
        await field(peer, "reason").fill("Inspected " + role + " on the synthetic drawing.");
        await peer.getByRole("checkbox", { name: /I checked the revision/ }).check();
        await view(peer, "sign-" + role);
        return peer;
      }),
    );
    const reviewed = await Promise.all(shot.map((peer) => clickWait(peer, "Record review", /\/reviews$/)));
    rec(
      "concurrent signatures on one immutable snapshot",
      reviewed.every((d) => d.snapshot_hash === a.decision.snapshot_hash),
    );
    await ready(p, cid);
    await link(p, "Review supplier access").waitFor();
    const signed = (await current(p, cid)).decision;
    rec(
      "all seats survive commit",
      signed.release_ready && new Set(signed.reviews.map((e) => e.actor)).size === 3 && signed.status === "reviewed",
    );
    await view(p, "reviewed");
    await Promise.all(shot.map((page) => page.context().close()));
  }

  return {
    pathQ,
    summary,
    field,
    choose,
    put,
    clickWait,
    ready,
    findUse,
    current,
    uses,
    safe,
    approved: await findUse(p),
  };
}
