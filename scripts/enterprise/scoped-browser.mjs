// A single file can be a different commitment at each site. Never choose by hash alone.
import { isDeepStrictEqual } from "node:util";
import { checkWorkspace } from "./workspace-browser.mjs";
import { approvedUse } from "./approved-use.mjs";

async function checkLinkedQuantities({ p, team, open, by, button, req, rec, view, noClip }, use) {
  const viewer = await open(team.viewer, 390, 840);
  const path = "usages/" + use.id;
  const check = "planning/quantity-check";
  const reference = (version) =>
    viewer.getByText("Reference only · " + use.design.part_number + " · " + use.site + " · v" + version);
  const read = (response) =>
    response.request().method() === "GET" && new URL(response.url()).pathname.endsWith("/" + path);
  const reconnect = async () => {
    await viewer.context().setOffline(true);
    await viewer.waitForFunction(() => !navigator.onLine);
    await viewer.context().setOffline(false);
  };
  await viewer.goto("/app/decisions/planning?usage=" + use.id);
  await reference(use.version).waitFor();
  const panel = viewer.locator("#quantity-check");
  const hand = by(panel, "Pieces on hand");
  const held = by(panel, "Reserved pieces");
  const demand = by(panel, "Additional demand");
  const preserved = async () =>
    (await hand.inputValue()) === "17" &&
    (await held.inputValue()) === "6" &&
    (await demand.inputValue()) === "15";
  const answer = panel.getByText("11 pieces available. 4 pieces short.", { exact: true });
  const expected = (version) => ({
    kind: "stock",
    on_hand: 17,
    reserved: 6,
    demand: 15,
    usage_id: use.id,
    usage_version: version,
  });
  const submit = async () => {
    const [reply] = await Promise.all([
      viewer.waitForResponse(
        (r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith("/" + check),
      ),
      button(panel, "Check quantities").click(),
    ]);
    return { status: reply.status(), sent: reply.request().postDataJSON(), data: await reply.json() };
  };
  const calculated = async (reply, version) => {
    await answer.waitFor();
    return (
      reply.status === 200 &&
      isDeepStrictEqual(reply.sent, expected(version)) &&
      reply.data.result.available === 11 &&
      reply.data.result.gap === 4
    );
  };

  await hand.fill("17");
  await held.fill("6");
  await demand.fill("15");
  rec(
    "A read grant permits a quantity check for the exact use version",
    await calculated(await submit(), use.version),
  );
  await noClip(viewer, 320);
  await view(viewer, "quantity-linked");

  // Interrupt only the reference read. The retry and all policy decisions reach the real API.
  await viewer.route((url) => url.pathname.endsWith("/" + path), (route) => route.abort(), { times: 1 });
  await reconnect();
  const retry = button(viewer, "Retry");
  await retry.waitFor();
  rec(
    "Interrupted access verification hides the linked quantity result",
    !(await panel.isVisible()) && !(await reference(use.version).isVisible()) && !(await answer.isVisible()),
  );
  await view(viewer, "quantity-interrupted");
  const [resumed] = await Promise.all([viewer.waitForResponse(read), retry.click()]);
  await reference(use.version).waitFor();
  await answer.waitFor();
  rec("Retry restores all three linked quantity inputs", resumed.status() === 200 && (await preserved()));
  await view(viewer, "quantity-retry");

  const update = await req(p, path, "PATCH", {
    command_id: crypto.randomUUID(),
    expected_version: use.version,
    requirements: { quantity: use.requirements.quantity + 1 },
  });
  const next = use.version + 1;
  const [changed] = await Promise.all([viewer.waitForResponse(read), reconnect()]);
  await reference(next).waitFor();
  const warning = panel.getByText("The reference changed. Review your entries and check again.", { exact: true });
  await warning.waitFor();
  const stale = await req(viewer, check, "POST", expected(use.version));
  rec(
    "A revised use hides the old result and rejects the stale quantity request",
    update.status === 200 &&
      update.data.version === next &&
      changed.status() === 200 &&
      stale.status === 409 &&
      !(await answer.count()) &&
      (await preserved()),
  );
  await noClip(viewer, 1280);
  await view(viewer, "quantity-changed");
  rec(
    "An explicit recheck uses the revised reference",
    (await calculated(await submit(), next)) && !(await warning.count()),
  );

  const history = await req(p, path + "/history");
  const grant = history.data.grants.find(
    (g) => g.user_id === team.viewer.id && g.action === "read" && !g.revoked_at,
  );
  const revoked = await req(p, path + "/grants/" + grant.id + "/revoke", "POST", {
    command_id: crypto.randomUUID(),
    expected_version: next,
    reason: "The linked-use review ended",
  });
  const [denied, refused] = await Promise.all([viewer.waitForResponse(read), submit()]);
  await panel.waitFor({ state: "detached" });
  await viewer.getByText("This record is unavailable or you no longer have access.").waitFor();
  rec(
    "Revocation denies the linked check and removes the draft and reference",
    revoked.status === 200 &&
      revoked.data.id === grant.id &&
      typeof revoked.data.revoked_at === "string" &&
      refused.status === 404 &&
      isDeepStrictEqual(refused.sent, expected(next)) &&
      denied.status() === 404 &&
      !(await reference(next).count()) &&
      !(await viewer.getByText(use.site).count()),
  );
  await view(viewer, "quantity-denied");
  await viewer.context().close();
}

await checkWorkspace(async (workspace) => {
  const { p, team, tube, rec, req, open, button, view, link, clickFor, noClip } = workspace;
  const { approved: north, field } = await approvedUse(workspace);
  const part = "/app/part/" + tube;
  const { source, part_number, revision, iteration, representation, units, lifecycle } = north.design;
  const southSite = "Plant South · الصيانة · Prüfmittelstandort · 工場";
  const makeUse = (site) =>
    req(p, "usages", "POST", {
      command_id: crypto.randomUUID(),
      expected_version: 0,
      mesh_hash: tube,
      design: {
        source,
        part_number,
        revision,
        iteration,
        representation,
        units,
        lifecycle,
        evidence: "Demonstration B-07",
      },
      program: north.program,
      site,
      duty: "Weekly inspection",
      occurrence: "007A",
      variant: "Left",
      requirements: {
        quantity: 100,
        process: "cnc_3axis",
        material: "aluminum",
        grade: "6061",
        tolerance_class: "standard",
      },
    });
  const create = await makeUse(southSite);
  if (create.status !== 201)
    console.log("second use", create.status, JSON.stringify(create.data?.detail).slice(0, 210));
  rec(
    "A second use references the same file, part and revision",
    create.status === 201 &&
      create.data.id !== north.id &&
      create.data.site === southSite &&
      create.data.mesh_hash === tube &&
      north.mesh_hash === tube &&
      typeof north.design_id === "string" &&
      north.design_id.length > 0 &&
      create.data.design_id === north.design_id &&
      north.design.part_number === "00017" &&
      north.design.revision === "B" &&
      isDeepStrictEqual(create.data.design, north.design),
  );
  const south = create.data;
  const picker = (page) => page.getByRole("navigation", { name: "Uses of this part" });
  const choose = async (page) => {
    await page.goto(part);
    await page
      .getByRole("heading", {
        name: /^(Choose a use|Part not found|This part didn't load|ring.stl|Part unavailable)$/,
      })
      .first()
      .waitFor({ timeout: 12000 });
  };
  const openResult = button(p, "Open result");
  await openResult.waitFor({ timeout: 5000 });
  await openResult.click();
  await p.locator("main").first().waitFor();
  await p
    .getByRole("heading", { name: /^(Choose a use|ring.stl|Part not found)$/ })
    .first()
    .waitFor({ timeout: 7000 });
  await view(p, "after-approval");
  console.log(
    "Opened",
    new URL(p.url()).pathname.split("/").slice(0, 3).join("/"),
    await p.locator("main h1").first().innerText(),
  );
  rec(
    "An older check cannot reopen an unscoped answer after the first controlled use",
    (await picker(p).isVisible()) && !(await p.locator(".pv .sheet").count()),
  );

  await choose(p);
  await view(p, "part-entry");
  const title = await p.locator("main h1").first().textContent({ timeout: 3000 });
  console.log("page", title);
  rec("Uses replace the missing generic part", (await picker(p).isVisible()) && title === "Choose a use");
  const matches = picker(p).getByRole("link");
  rec(
    "Exactly two uses, no unscoped price or mesh",
    (await matches.count()) === 2 && (await p.locator("canvas,.chart-hit,.sheet").count()) === 0,
  );
  const atPlant = (page) => picker(page).getByRole("link", { name: /Plant South/ });
  for (const width of [320, 390, 768, 1280, 1440]) for (const dir of ["ltr", "rtl"]) await noClip(p, width, dir);
  await noClip(p, 390);
  await view(p, "choose-mobile", true);
  await noClip(p, 1280);
  const viewer = await open(team.viewer, 390, 820);
  await choose(viewer);
  rec(
    "Viewer sees only the explicitly granted use",
    (await picker(viewer).getByRole("link").count()) === 1 && (await atPlant(viewer).count()) === 0,
  );
  await picker(viewer).getByRole("link").first().click();
  await button(viewer, "History").waitFor();
  rec(
    "Viewer opens the right scoped record and has no editing controls",
    new URL(viewer.url()).searchParams.get("usage") === north.id &&
      !(await button(viewer, "Edit requirements").count()) &&
      !(await button(viewer, "Recalculate this use").count()),
  );
  await viewer.goto("/app/decisions?batch=1");
  await viewer.getByRole("heading", { name: "Calculation unavailable", exact: true }).waitFor();
  rec(
    "Read-only users can return to the queue without a batch control",
    (await link(viewer, "Return to queue").isVisible()) && (await button(viewer, "Calculate batch").count()) === 0,
  );
  await view(viewer, "read-only-batch");
  const denied = await req(viewer, "usages/decision-batch", "POST", {
    command_id: crypto.randomUUID(),
    lines: [{ usage_id: north.id, expected_version: north.version }],
  });
  rec("Read-only role refused at the API", denied.status === 403);
  const outside = await open(team.outside);
  await choose(outside);
  rec(
    "A different organization cannot enumerate usage links",
    (await outside.getByRole("heading", { name: "Part not found" }).isVisible()) &&
      !(await picker(outside).count()) &&
      !(await outside.locator("main").innerText()).includes(north.program),
  );
  await Promise.all([viewer.context().close(), outside.context().close()]);
  await atPlant(p).focus();
  await p.keyboard.press("Enter");
  await button(p, "History").waitFor();
  rec(
    "Keyboard opens the chosen site, keeping the filter on return",
    new URL(p.url()).searchParams.get("usage") === south.id && new URL(p.url()).searchParams.get("part") === tube,
  );
  await button(p, "Requirements").click();
  await button(p, "Edit requirements").click();
  await field(p, "demand_basis").selectOption("bom");
  await field(p, "demand_year").fill("2032");
  await field(p, "parent_assembly").fill("ASSY-017");
  await field(p, "units_per_parent").fill("4");
  await button(p, "Save revision").click();
  rec(
    "Missing BOM quantity stays on the form",
    await field(p, "bom_roots_per_year").evaluate((el) => el.validity.valueMissing),
  );
  await field(p, "bom_roots_per_year").fill("12");
  await p.getByText(/Declared demand · 48 units in 2032/).waitFor();
  await field(p, "demand_basis").selectOption("flat");
  await field(p, "annual_volume").fill("9999");
  await field(p, "demand_basis").selectOption("bom");
  rec(
    "Direct quantity is excluded and assembly quantities are restored",
    !(await p.locator('[name="annual_volume"]').count()) &&
      (await field(p, "bom_roots_per_year").inputValue()) === "12",
  );
  await view(p, "assembly-demand", true);
  const revised = await clickFor(p, "Save revision", "/usages/" + south.id, 200, "PATCH");
  rec(
    "Only the chosen site's annual demand changes",
    revised.version === 2 &&
      revised.requirements.demand_basis === "bom" &&
      !revised.requirements.annual_volume &&
      revised.requirements.bom_roots_per_year === 12 &&
      revised.requirements.units_per_parent === 4 &&
      revised.requirements.demand_year === 2032 &&
      (await req(p, "usages/" + north.id)).data.decision.release_ready,
  );
  await p.reload();
  await button(p, "History").waitFor();
  await button(p, "Requirements").click();
  await button(p, "Edit requirements").click();
  rec(
    "Assembly basis survives reload",
    (await field(p, "demand_basis").inputValue()) === "bom" &&
      (await field(p, "units_per_parent").inputValue()) === "4",
  );
  await button(p, "Cancel").click();
  await link(p, "Work queue").last().click();
  await p.locator("[data-entry]").first().waitFor();
  rec(
    "Return restores both uses of the same file",
    new URL(p.url()).searchParams.get("part") === tube && (await p.locator("[data-entry]").count()) === 2,
  );

  const batch = async () => {
    await link(p, "Calculate selected uses").click();
    const form = p.getByRole("group", { name: "Uses on this page" });
    await form.waitFor();
    await form.getByRole("checkbox", { name: /Plant North/ }).check();
    await form.getByRole("checkbox", { name: /Plant South/ }).check();
    await p.getByText("2 selected · 1 file").waitFor();
    return form;
  };
  const sign = p.getByRole("checkbox", { name: /I understand this supersedes/ });
  await batch();
  await button(p, "Calculate batch").click();
  rec(
    "Without replacement confirmation the form stays open and reviews stay current",
    (await sign.evaluate((el) => el.validity.valueMissing)) &&
      (await req(p, "usages/" + north.id)).data.decision.release_ready,
  );
  await sign.check();
  const changed = await req(p, "usages/" + south.id + "/decisions", "POST", {
    expected_version: 2,
    command_id: crypto.randomUUID(),
    expected_decision_id: null,
    rerun: true,
  });
  rec("Other tab completes one new calculation", changed.status === 201);
  await clickFor(p, "Calculate batch", "/usages/decision-batch", 409);
  await p.getByText(/active calculation changed/i).waitFor();
  rec(
    "Stale batch leaves both decisions and approvals untouched",
    (await req(p, "usages/" + north.id)).data.decision.release_ready &&
      (await req(p, "usages/" + south.id)).data.decision.id === changed.data.id,
  );
  await view(p, "same-version-conflict", true);
  await link(p, "Return to queue").click();
  await button(p, "Refresh").click();
  await p.locator("[data-entry]").first().waitFor();
  const leases = await batch();
  await sign.check();
  await leases.getByRole("checkbox", { name: /Plant South/ }).uncheck();
  rec("A changed set requires a fresh confirmation", !(await sign.isChecked()));
  await leases.getByRole("checkbox", { name: /Plant South/ }).check();
  await sign.check();
  for (const w of [320, 390, 768, 1280, 1440]) await noClip(p, w, w === 768 ? "rtl" : "ltr");
  await noClip(p, 1280);
  await view(p, "batch", true);
  const route = "**/usages/decision-batch*";
  let original, posted;
  await p.route(
    route,
    async (r) => {
      const answer = await r.fetch();
      original = r.request().postDataJSON();
      posted = await answer.json();
      if (answer.status() !== 201) console.log("lost response", answer.status(), posted.detail);
      await r.abort("failed");
    },
    { times: 1 },
  );
  await button(p, "Calculate batch").click();
  await button(p, "Retry same batch").waitFor({ timeout: 15000 });
  rec(
    "The server committed before the browser lost the response",
    posted?.files === 1 && posted?.decisions.length === 2,
  );
  rec(
    "Lost response does not allow changing a request which may already be committed",
    (await leases.getByRole("checkbox").first().isDisabled()) && (await sign.isDisabled()),
  );
  await view(p, "acknowledgement-lost", true);
  let intermediate;
  await p.route(
    route,
    async (r) => {
      intermediate = r.request().postDataJSON();
      const replay = await r.fetch();
      const doc = await replay.json();
      await r.fulfill({ response: replay, json: { ...doc, decisions: [...doc.decisions].reverse() } });
    },
    { times: 1 },
  );
  await button(p, "Retry same batch").click();
  await p.getByText(/reply did not match your selection/i).waitFor();
  rec(
    "A transposed response cannot swap plant prices",
    JSON.stringify(original) === JSON.stringify(intermediate) &&
      !(await p.getByRole("list", { name: "Recorded calculations" }).count()),
  );
  const [retry, repeated] = await Promise.all([
    p.waitForRequest((r) => new URL(r.url()).pathname.endsWith("/usages/decision-batch")),
    clickFor(p, "Retry same batch", "/usages/decision-batch", 201),
  ]);
  rec(
    "Retry only requests the original operation",
    JSON.stringify(original) === JSON.stringify(retry.postDataJSON()) &&
      repeated.decisions.every((item, i) => item.id === posted.decisions[i].id),
  );
  const received = p.getByRole("list", { name: "Recorded calculations" });
  await received.waitFor({ timeout: 7500 });
  rec(
    "One geometry, independent 100 and 250 unit calculations",
    repeated.files === 1 &&
      repeated.decisions
        .map((item) => item.snapshot.inputs.quantity)
        .sort((a, b) => a - b)
        .join() === "100,250" &&
      repeated.decisions.every((item) => !item.release_ready && item.missing_seats.length === 3),
  );
  for (const row of [north, south]) {
    const history = (await req(p, "usages/" + row.id + "/history")).data.decisions;
    const next = repeated.decisions.find((item) => item.snapshot.usage_id === row.id);
    const item = received.getByRole("listitem").filter({ hasText: row.site });
    const amount = next.estimate.unit_cost_usd;
    const display = amount.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 6 });
    rec(
      row.site + " shows " + display + " each for " + next.estimate.quantity + " units",
      (await item.getByText(display, { exact: true }).isVisible()) &&
        (await item.innerText()).includes("USD each · " + next.estimate.quantity + " per order"),
    );
    rec(
      row.site + " keeps exactly one superseded and one new calculation",
      history?.length === 2 &&
        history.filter((h) => h.status === "superseded").length === 1 &&
        history.some((h) => h.id === next.id && h.status === "blocked") &&
        (await received.getByText(next.snapshot_hash.slice(0, 16), { exact: true }).isVisible()),
    );
  }
  await noClip(p, 320);
  await view(p, "two-results-mobile", true);
  await noClip(p, 1280);
  await view(p, "two-results", true);
  await received.getByRole("link", { name: /Plant South/ }).click();
  await button(p, "History").click();
  rec(
    "Opening a result retrieves the selected plant's history",
    new URL(p.url()).searchParams.get("usage") === south.id,
  );

  await button(p, "Decision").click();
  await p.getByRole("checkbox", { name: /I understand a new calculation/ }).check();
  const saved = await clickFor(p, "Recalculate this use", "/usages/" + south.id + "/decisions", 201);
  rec(
    "Recalculation only supersedes the version open for editing",
    saved.snapshot.usage_id === south.id &&
      saved.id !== repeated.decisions.find((d) => d.snapshot.usage_id === south.id).id &&
      (await req(p, "usages/" + north.id + "/history")).data.decisions.length === 2,
  );
  const extras = [];
  for (let i = 1; i <= 19; i++) {
    const more = await makeUse("Plant " + i + " · Standort für Ersatzteilbedarf · العمليات · 工場");
    if (more.status !== 201) throw Error("Could not create use " + i + ": " + more.status);
    extras.push(more.data);
  }
  await choose(p);
  rec(
    "The drawing shows twenty permitted uses and offers the full list",
    (await picker(p).getByRole("link").count()) === 20,
  );
  await link(p, "Filter all permitted uses").click();
  await p.locator("[data-entry]").nth(20).waitFor();
  await link(p, "Calculate selected uses").click();
  const options = p.getByRole("group", { name: "Uses on this page" }).getByRole("checkbox");
  for (let i = 0; i < 20; i++) await options.nth(i).check();
  rec(
    "Twenty selected items prevent a twenty-first selection",
    (await options.nth(20).isDisabled()) && (await options.nth(19).isEnabled()),
  );
  await options.first().uncheck();
  rec("Removing one selection makes room for another", await options.nth(20).isEnabled());
  const many = [...extras, north, revised];
  const blocked = await req(p, "usages/decision-batch", "POST", {
    command_id: crypto.randomUUID(),
    lines: many.map((r) => ({ usage_id: r.id, expected_version: r.version })),
  });
  rec(
    "API rejects an oversized submission before calculating",
    blocked.status === 422 && (await req(p, "usages/" + extras[0].id + "/history")).data.decisions.length === 0,
  );
  await checkLinkedQuantities(workspace, north);
});
