import { isDeepStrictEqual as same } from "node:util";
import { approvedAssembly } from "./approved-assembly.mjs";
import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(async (workspace) => {
  const { p, team, rec, open, button, link, txt, view, req, clickFor, noClip } = workspace;
  const { created, hash, costs, reviewer, each, confirm, date } = await approvedAssembly(workspace);
  const supplier = await open(team.supplier, 390, 844);
  const desk = "/app/decisions/sourcing";
  const source = desk + "?usage=" + created.id;
  const api = "supplier-evidence";
  const inbox = api + "/inbox";
  const comparison = api + "/comparison/" + created.id;
  const field = (page, name) => page.locator('form [name="' + name + '"]:visible');
  const heading = (page, name) => page.getByRole("heading", { name, exact: true });
  const checkLayout = async (page) => {
    for (const width of [320, 390, 640, 1280]) for (const dir of ["ltr", "rtl"]) await noClip(page, width, dir);
    await noClip(page, page === supplier ? 390 : 1280);
  };

  await supplier.goto(desk);
  await heading(supplier, "No active requests").waitFor();
  await button(supplier, "Show account proof").click();
  const proof = await supplier.getByRole("textbox", { name: "Account proof", exact: true }).inputValue();
  await button(supplier, "Hide proof").click();
  await p.goto(desk + "?tab=contacts");
  await heading(p, "Approve a facility contact").waitFor();
  await each(p, "", {
    facility_id: "Workshop A",
    supplier_group: "Vendor 01",
    contact_label: "Purchasing · Werkzeugbaugesellschaft · 製造拠点 · تصنيع",
    expires_at: date(18).toISOString().slice(0, 16),
    verification_ref: "SYNTHETIC-REVIEW",
  });
  await confirm(p, /I confirmed this person/);
  const contact = await (async () => {
    try {
      await each(p, "", { email: team.supplier.email, proof });
      return await clickFor(p, "Approve contact", "/contacts");
    } finally {
      // Never include even a disposable contact proof in a failure screenshot.
      await p.goto("about:blank");
    }
  })();
  rec("The buyer approved only the intended fabricator", contact.recipient_id === team.supplier.id);

  async function issue(previous) {
    const ids = async () => (await req(supplier, inbox)).data.invitations.map((item) => item.id);
    const before = await ids();
    await p.goto(source + (previous ? "&renew=" + previous.id : ""));
    await button(p, "Preview recipient copy").waitFor();
    if (!previous) await field(p, "contact").selectOption(contact.id);
    else rec("The replacement retains the named contact", (await field(p, "contact").inputValue()) === contact.id);
    await field(p, "expires").fill(date(3).toISOString().slice(0, 16));
    await p.locator("input[name=permission][value=reply]").check();
    const preview = await clickFor(p, "Preview recipient copy", "/invitations/preview");
    const [part] = preview.parts;
    rec(
      "The preview binds ten A36 assemblies to the approved shop process and inspection",
      part.quantity === 10 &&
        part.process === "weldment_fab" &&
        same(part.fabrication, {
          members: 4,
          joints: 4,
          grade: "A36",
          shop_process: "Shop method fixture",
          inspection: "FAI",
        }),
    );
    rec("Preview leaves the supplier inbox unchanged", same(await ids(), before));
    await confirm(p, /I approve this recipient/);
    const request = await clickFor(p, previous ? "Replace request" : "Issue request", "/invitations");
    await button(p, "Refresh request").waitFor();
    rec("Issue preserves the preview digest", request.manifest_sha256 === preview.manifest_sha256);
    await supplier.goto(desk);
    const entries = link(supplier, "Open request");
    await entries.first().waitFor();
    rec("The supplier sees one current invitation", (await entries.count()) === 1);
    await entries.click();
    await heading(supplier, "Assembly scope").waitFor();
    await txt(supplier, "A36").waitFor();
    const received = (await req(supplier, inbox + "/" + request.id)).data;
    rec(
      "The recipient sees the exact graded preview without buyer costs or CAD",
      new URL(supplier.url()).searchParams.get("received") === request.id &&
        same(received.parts, preview.parts) &&
        !part.cad &&
        !part.estimate &&
        received.invitation.manifest_sha256 === preview.manifest_sha256 &&
        !["breakdown", "snapshot_hash", hash].some((value) => JSON.stringify(received).includes(value)),
    );
    return request;
  }

  const first = await issue();
  const scope = {
    quantity: 10,
    process: "weldment_fab",
    revision: "E",
    valid_until: date(10).toISOString().slice(0, 10),
    charges: { tooling: "100", setup: "10", freight: "50", tax: "5", inspection: "15", minimum: "0" },
  };
  const terms = { currency: "USD", terms: "EXW", lead_days: "10", lead_basis: "Business days after order" };
  const supplied = { ...costs, material: "11.123456" };
  const price = "21.123456";
  const post = (request, amount, offerScope) =>
    req(supplier, inbox + "/" + request.id + "/offers", "POST", {
      ...terms,
      lead_days: 10,
      line: 1,
      amount,
      scope: offerScope,
      idempotency_key: crypto.randomUUID(),
    });
  await view(supplier, "weldment-scope", true);
  await button(supplier, "Make a bid").click();
  await supplier.getByText(/Quote 10 completed assemblies in A36/).waitFor();
  for (const key of ["quantity", "process", "revision"]) {
    const input = field(supplier, key);
    rec(
      "The supplier cannot edit the requested " + key,
      !(await input.isEditable()) && (await input.inputValue()) === String(scope[key]),
    );
  }
  rec("An assembly bid has no free-form price", (await field(supplier, "amount").count()) === 0);
  await each(supplier, "", { ...terms, valid_until: scope.valid_until });
  await confirm(supplier, /every additional charge/);
  await each(supplier, "", scope.charges);
  await confirm(supplier, /I confirm this price/);
  await each(supplier, "assembly_", { material: supplied.material });
  await button(supplier, "Submit bid").click();
  rec(
    "A blank cutting cost blocks submission",
    await field(supplier, "assembly_cutting").evaluate((input) => input.validity.valueMissing),
  );
  const material = await post(first, supplied.material, scope);
  rec(
    "A material-only bid cannot enter the comparison",
    material.status === 422 &&
      material.data?.code === "VALIDATION_ERROR" &&
      material.data.message === "Provide the eight fabrication costs for one completed assembly." &&
      !(await req(supplier, inbox + "/" + first.id)).data.offers.length &&
      !(await req(p, comparison)).data.groups.length,
  );
  await each(supplier, "assembly_", { ...supplied, joining: "0" });
  await button(supplier, "Submit bid").click();
  await supplier.getByText(/Check the eight assembly costs/).waitFor();
  await view(supplier, "weldment-joining", true);
  await each(supplier, "assembly_", { ...supplied, material: "9999999999" });
  await button(supplier, "Submit bid").click();
  await supplier.getByText(/must be below 10 billion/).waitFor();
  rec("Invalid sums leave no bid", !(await req(supplier, inbox + "/" + first.id)).data.offers.length);
  await each(supplier, "assembly_", supplied);
  await supplier.locator("output.desk-cost").getByText(price, { exact: true }).waitFor();
  rec(
    "Correcting the price clears the prior warning",
    !(await supplier.getByText(/must be below 10 billion/).count()),
  );
  await checkLayout(supplier);
  await view(supplier, "weldment-bid", true);
  const bid = await clickFor(supplier, "Submit bid", "/" + first.id + "/offers");
  await txt(supplier, "Bid 1 recorded.").waitFor();
  rec(
    "The first bid records eight supplier costs and the current manifest at six decimals",
    bid.version === 1 &&
      bid.amount === price &&
      same(bid.scope, {
        ...scope,
        fabrication: { manifest_sha256: first.manifest_sha256, breakdown: supplied },
      }),
  );
  await view(supplier, "weldment-submitted", true);

  await p.goto(source);
  await heading(p, "Bid comparison").waitFor();
  await txt(p, "USD 391.234560").waitFor();
  await txt(p, "USD 21.123456 per assembly").waitFor();
  const ranked = (await req(p, comparison)).data.groups;
  rec(
    "The buyer sees ten assemblies plus the six lot charges exactly once",
    ranked.length === 1 &&
      ranked[0].bids.length === 1 &&
      ranked[0].bids[0].offer.id === bid.id &&
      ranked[0].bids[0].total === "391.234560",
  );
  rec("The fabricator cannot read the buyer comparison", (await req(supplier, comparison)).status === 404);
  await checkLayout(p);
  await view(p, "weldment-compared", true);
  await p.goto(desk + "?sent=" + first.id);
  await link(p, "Record this bid").click();
  await heading(p, "Fabrication costs for one completed assembly").waitFor();
  const locked = async (name, expected) => {
    const input = field(p, name);
    return !(await input.isEditable()) && (await input.inputValue()) === expected;
  };
  rec(
    "Buyer evidence preserves the supplier amount and all eight operations as read-only",
    (await locked("amount", price)) &&
      (await Promise.all(Object.entries(supplied).map(([key, value]) => locked("job_" + key, value)))).every(Boolean),
  );
  await each(p, "", {
    reference: "A36-٠٤ · 製造拠点",
    spec_revision: "E",
    finish: "No finish",
    permission_ref: "Demonstration only",
    drawing_sha256: "a".repeat(64),
    source_doc_sha256: "b".repeat(64),
  });
  await confirm(p, /Private comparison/);
  await confirm(p, /I matched this line/);
  const [submitted, draft] = await Promise.all([
    p.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname.endsWith("/imports/preview")),
    clickFor(p, "Preview source line", "/imports/preview"),
  ]);
  const [line] = submitted.postDataJSON().rows;
  rec(
    "The source preview keeps inspection requirements separate from all six lot charges",
    line.inspection === "FAI" &&
      line.weldment.inspection === "FAI" &&
      line.weldment.inspection_cost === supplied.inspection_cost &&
      same(line.charges, scope.charges),
  );
  rec("The exact named fabrication bid is ready for review", draft.counts.ready === 1);
  await confirm(p, /checked the counts/);
  const committed = await clickFor(p, "Import ready lines", "/imports/" + draft.id + "/commit");
  const id = committed.rows[0].evidence_id;
  await reviewer.goto("/app/decisions/evidence?receipt=" + id);
  await heading(reviewer, "Fabrication source per assembly").waitFor();
  await each(reviewer, "", { decision: "accepted", reason: "I checked each operation against the signed bid." });
  await confirm(reviewer, /source, scope/);
  const accepted = await clickFor(reviewer, "Record decision", "/register/" + id + "/review");
  rec(
    "The independent reviewer accepts the exact assembly, bid version and operation amounts",
    accepted.eligible &&
      accepted.offer_id === bid.id &&
      accepted.cad_sha256 === hash &&
      accepted.revision === "E" &&
      accepted.weldment.assembly_sha256 === hash &&
      accepted.amount === price &&
      accepted.material === "A36" &&
      Object.entries(supplied).every(([key, value]) => accepted.weldment[key] === value),
  );
  await reviewer.reload();
  await heading(reviewer, "Fabrication source per assembly").waitFor();
  const receipt = (await req(reviewer, api + "/register")).data.records.find((row) => row.id === id);
  rec(
    "The reviewed receipt retains the inspection plan, unit inspection cost and all six lot charges",
    receipt?.eligible &&
      receipt.offer_id === bid.id &&
      receipt.inspection === "FAI" &&
      receipt.weldment.inspection === "FAI" &&
      receipt.weldment.inspection_cost === supplied.inspection_cost &&
      same(receipt.charges, scope.charges),
  );
  await view(reviewer, "weldment-reviewed", true);

  await button(supplier, "Correct bid").click();
  await each(supplier, "assembly_", { cutting: "1", fit_up: "2" });
  await confirm(supplier, /every additional charge/);
  await confirm(supplier, /I confirm this price/);
  const corrected = await clickFor(supplier, "Submit correction", "/" + first.id + "/offers");
  await txt(supplier, "Bid 2 recorded.").waitFor();
  const records = (await req(p, api + "/register")).data.records;
  rec(
    "A same-total correction retires the reviewed source",
    corrected.version === 2 &&
      corrected.previous_id === bid.id &&
      corrected.amount === price &&
      same(corrected.scope.fabrication.breakdown, { ...supplied, cutting: "1", fit_up: "2" }) &&
      records.length === 1 &&
      records[0].id === id &&
      !records[0].eligible &&
      records[0].exclusions.includes("authorization_or_scope_changed"),
  );
  const latest = (await req(p, comparison)).data.groups;
  rec(
    "Only the corrected operation split remains in the ranking",
    latest.length === 1 && latest[0].bids.length === 1 && latest[0].bids[0].offer.id === corrected.id,
  );
  await view(supplier, "weldment-corrected", true);

  const replacement = await issue(first);
  const stale = await post(replacement, price, corrected.scope);
  const history = (await req(p, api + "/invitations/" + first.id)).data;
  rec(
    "A replacement rejects the prior manifest and preserves buyer history",
    replacement.manifest_sha256 !== first.manifest_sha256 &&
      stale.status === 422 &&
      stale.data?.code === "VALIDATION_ERROR" &&
      stale.data.message === "Use the current assembly request for this facility." &&
      (await req(supplier, inbox + "/" + first.id)).status === 404 &&
      history.invitation.status === "superseded" &&
      same(
        history.offers.map((offer) => offer.id),
        [bid.id, corrected.id],
      ) &&
      !(await req(supplier, inbox + "/" + replacement.id)).data.offers.length &&
      !(await req(p, comparison)).data.groups.length,
  );
  await button(supplier, "Messages and bids").click();
  await txt(supplier, "No bid yet.").waitFor();
  await view(supplier, "weldment-replacement", true);
  const fresh = await post(replacement, price, {
    ...corrected.scope,
    fabrication: { ...corrected.scope.fabrication, manifest_sha256: replacement.manifest_sha256 },
  });
  rec(
    "A fresh bid on the replacement starts at version one",
    fresh.status === 200 &&
      fresh.data.version === 1 &&
      (await req(p, comparison)).data.groups[0].bids[0].offer.id === fresh.data.id,
  );
});
