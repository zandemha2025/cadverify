import { checkWorkspace } from "./workspace-browser.mjs";
import { approvedUse } from "./approved-use.mjs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";

await checkWorkspace(async (workspace) => {
  const { p, team, rec, open, button, link, view, txt, by, req, clickFor, noClip, tube } = workspace;
  const { approved: a, field, put } = await approvedUse(workspace);
  p.setDefaultTimeout(16000);
  const desk = "/app/decisions/sourcing",
    services = "supplier-evidence",
    source = desk + "?usage=" + a.id;
  const date = (inDays = 2, len = 16) => new Date(Date.now() + 86400000 * inDays).toISOString().slice(0, len);
  const supplier = await open(team.supplier, 390, 844);
  const other = await open(team.another, 1280, 900);
  const heading = (page, name) => page.getByRole("heading", { name, exact: true });
  const note = (page, part) => page.locator(".desk-note").filter({ hasText: part }).first();
  const check = (page, name) => page.getByRole("checkbox", { name });
  const contact = async (page, user, idx) => {
    page.setDefaultTimeout(16000);
    await page.goto(desk);
    await heading(page, "No active requests").waitFor();
    if (!idx) await view(page, "inbox-empty");
    await button(page, "Show account proof").click();
    const code = page.getByRole("textbox", { name: "Account proof", exact: true });
    await code.waitFor();
    const proof = await code.inputValue();
    rec("Signed in recipient proof has expected format", /^[0-9a-f]{64}$/.test(proof));
    await button(page, "Hide proof").click();
    await p.goto(desk + "?tab=contacts");
    await heading(p, "Approve a facility contact").waitFor();
    await put(p, {
      email: user.email,
      proof,
      facility_id: idx ? "Workshop B" : "Workshop A",
      supplier_group: idx ? "Vendor 02" : "Vendor 01",
      contact_label: "Purchasing · Werkzeugbaugesellschaft · 製造拠点 · تصنيع",
      expires_at: date(18),
      verification_ref: "SYNTHETIC-REVIEW-" + idx,
    });
    await check(p, /I confirmed this person/).check();
    const result = await clickFor(p, "Approve contact", "/contacts");
    await note(p, "Contact approved").waitFor();
    rec("Contact is named and proof excluded", result.recipient_id === user.id && !result.proof && !result.email);
    return result;
  };
  const one = await contact(supplier, team.supplier, 0),
    two = await contact(other, team.another, 1);
  await heading(p, "Current approvals · 2").waitFor();
  await view(p, "contacts");
  async function loseReply(page, submit, retry, suffix) {
    let committed, first, second;
    const target = "**/" + suffix + "*";
    await page.route(
      target,
      async (r) => {
        const reply = await r.fetch();
        if (reply.status() === 200) committed = await reply.json();
        first = r.request().postDataJSON();
        await r.abort("timedout");
      },
      { times: 1 },
    );
    await button(page, submit).click();
    await page.locator(".desk-problem:visible").first().waitFor();
    rec("Lost response after a committed " + suffix, !!committed?.id);
    await button(page, retry).waitFor({ timeout: 3500 });
    await view(page, "lost-" + suffix + "-" + submit.split(" ").at(-1), true);
    await page.route(
      target,
      async (r) => {
        second = r.request().postDataJSON();
        await r.continue();
      },
      { times: 1 },
    );
    const replay = await clickFor(page, retry, "/" + suffix);
    rec(
      "Same command and receipt for " + suffix,
      JSON.stringify(first) === JSON.stringify(second) && replay.id === committed.id,
    );
    return replay;
  }
  const grant = async (contact, perms, { renew = "", sensitive = false } = {}) => {
    const account = contact === one ? supplier : other;
    const before = (await req(account, services + "/inbox")).data.invitations.map((row) => row.id);
    await p.goto(source + (renew ? "&renew=" + renew : ""));
    await button(p, "Preview recipient copy").waitFor();
    if (!renew) await field(p, "contact").selectOption(contact.id);
    else rec("Replacement stays tied to facility", (await field(p, "contact").inputValue()) === contact.id);
    rec("All extra rights initially withheld", (await p.locator("input[name=permission]:checked").count()) === 0);
    await field(p, "expires").fill(date(3));
    for (const perm of perms) await p.locator("input[name=permission][value=" + perm + "]").check();
    const copy = await clickFor(p, "Preview recipient copy", "/invitations/preview");
    await note(p, "Recipient preview").waitFor();
    const row = copy.parts[0];
    rec(
      "Exact lot and route. Explicit CAD and price",
      row.quantity === 250 &&
        row.process === "cnc_3axis" &&
        row.cad === perms.includes("cad") &&
        !!row.estimate === sensitive,
    );
    rec(
      "Preview grants no new access",
      JSON.stringify((await req(account, services + "/inbox")).data.invitations.map((row) => row.id)) ===
        JSON.stringify(before),
    );
    if (!renew && contact === one) {
      for (const width of [320, 390, 768, 1280, 1440])
        for (const direction of ["ltr", "rtl"]) await noClip(p, width, direction);
      await noClip(p, 1280);
      await view(p, "recipient-preview", true);
      await button(p, "Edit permissions").click();
      rec(
        "Preview edits preserve contact and rights",
        (await field(p, "contact").inputValue()) === contact.id &&
          (await p.locator("input[name=permission]:checked").count()) === perms.length,
      );
      const retry = await clickFor(p, "Preview recipient copy", "/invitations/preview");
      rec("Repeat preview has identical content", retry.manifest_sha256 === copy.manifest_sha256);
    }
    await check(p, /I approve this recipient/).check();
    const issued = renew
      ? await loseReply(p, "Replace request", "Retry same replacement", "invitations")
      : await clickFor(p, "Issue request", "/invitations");
    await button(p, "Refresh request").waitFor();
    rec("Exact preview issued", copy.manifest_sha256 === issued.manifest_sha256);
    return issued;
  };
  const a1 = await grant(one, ["reply", "zip"]);
  const b1 = await grant(two, ["reply"]);
  const read = async (page, invitation) => {
    await page.goto(desk);
    const entries = link(page, "Open request");
    await entries.first().waitFor();
    rec("Recipient has a single private invitation", (await entries.count()) === 1);
    await entries.first().click();
    await button(page, "Refresh request").waitFor();
    rec(
      "Inbox deep link matches exact invitation",
      new URL(page.url()).searchParams.get("received") === invitation.id,
    );
  };
  const download = async (page, name) => {
    const [file] = await Promise.all([
      page.waitForEvent("download", { timeout: 30000 }),
      button(page, name).click(),
    ]);
    const body = fs.readFileSync(await file.path());
    await file.delete();
    return body;
  };
  await read(supplier, a1);
  await read(other, b1);
  rec(
    "Recipient copy omits price and CAD",
    !(await button(supplier, "Download original CAD").count()) &&
      (await supplier.locator(".desk").innerText()).includes("Internal estimate withheld."),
  );
  rec(
    "ZIP permission is separate",
    (await button(supplier, "Download request ZIP").isVisible()) &&
      !(await button(other, "Download request ZIP").count()),
  );
  for (const tail of ["", "/cad/1", "/download.zip"]) {
    rec(
      "Other supplier denied " + (tail || "preview"),
      (await req(other, services + "/inbox/" + a1.id + tail)).status === 404,
    );
  }
  const unpackZip = (zip, expectedCad = "") =>
    JSON.parse(
      execFileSync(
        process.env.PYTHON || "python3",
        [
          "-c",
          `import hashlib,io,sys,zipfile
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as z:
 assert sorted(z.namelist()) == (["part.stl"] if sys.argv[1] else []) + ["request.json","request.pdf"]
 if sys.argv[1]: assert hashlib.sha256(z.read("part.stl")).hexdigest() == sys.argv[1]
 assert z.read("request.pdf").startswith(b"%PDF")
 print(z.read("request.json").decode())`,
          expectedCad,
        ],
        { input: zip, encoding: "utf8" },
      ),
    );
  const shared = unpackZip(await download(supplier, "Download request ZIP"));
  rec(
    "ZIP has the issued line and PDF. No bid or estimate",
    shared.manifest_sha256 === a1.manifest_sha256 &&
      shared.part.quantity === 250 &&
      !shared.part.estimate &&
      !shared.part.cad &&
      !shared.snapshot_hash &&
      !shared.actor_id,
  );
  await view(supplier, "request-on-phone", true);
  const message = async (page, id, action, body, buyer = false) => {
    await button(page, "Messages and bids").click();
    await page.getByRole("combobox", { name: "Action", exact: true }).selectOption(action);
    await field(page, "message").fill(body);
    const final = ["withdraw", "decline"].includes(action);
    if (final) await check(page, /closes the request/).check();
    if (final) await loseReply(page, "Confirm " + action, "Retry same message", "actions");
    else await clickFor(page, "Send " + action, "/" + id + "/actions");
    const result = note(page, final ? "Request closed" : " recorded.");
    await result.waitFor();
    if (!final) await txt(page, body).first().waitFor();
    rec("Recorded " + (buyer ? "buyer " : "supplier ") + action,
      final ? await result.isVisible() : await txt(page, body).first().isVisible());
  };
  await message(supplier, a1.id, "question", "Can we deliver in two lots? هل تقبلون دفعتين؟");
  await p.goto(desk + "?sent=" + a1.id);
  await message(p, a1.id, "answer", "A single lot only.", true);
  await button(supplier, "Refresh request").click();
  await button(supplier, "Messages and bids").click();
  await txt(supplier, "A single lot only.").waitFor();
  await noClip(supplier, 320, "rtl");
  await noClip(supplier, 390);
  await view(supplier, "questions-390", true);
  rec("Isolated messages", !(await req(other, services + "/inbox/" + b1.id)).data.actions.length);
  const place = async (
    page,
    id,
    { previous, amount = "12.750001", quantity = "250", all = true, offline = false } = {},
  ) => {
    await button(page, previous ? "Correct bid" : "Make a bid").click();
    await put(page, {
      amount,
      currency: "USD",
      quantity,
      terms: "EXW",
      lead_days: "10",
      lead_basis: "Business days after order",
      valid_until: date(10, 10),
    });
    if (all) {
      await check(page, /every additional charge/).check();
      await put(page, { tooling: "100", setup: "10", freight: "50", tax: "5", inspection: "15", minimum: "0" });
    }
    await check(page, /I confirm this price/).check();
    const post = previous ? "Submit correction" : "Submit bid";
    if (offline) {
      await view(page, "offer-on-phone", true);
      await page.context().setOffline(true);
      await button(page, post).click();
      await page.locator(".desk-problem").waitFor();
      rec("Offline failure preserves draft", (await field(page, "amount").inputValue()) === amount);
      await page.context().setOffline(false);
    }
    const bid = offline
      ? await loseReply(page, "Retry same bid", "Retry same bid", "offers")
      : await clickFor(page, post, "/" + id + "/offers");
    await note(page, "Bid " + bid.version + " recorded").waitFor();
    rec(
      "Stable bid revision and exact decimal",
      bid.amount === amount && bid.version === (previous ? previous.version + 1 : 1),
    );
    return bid;
  };
  const bidA = await place(supplier, a1.id, { offline: true });
  const bidB = await place(other, b1.id, {});
  const compare = async () => {
    const [response] = await Promise.all([
      p.waitForResponse((r) => new URL(r.url()).pathname.endsWith("/comparison/" + a.id)),
      p.goto(source),
    ]);
    await heading(p, "Bid comparison").waitFor();
    return response.json();
  };
  const first = await compare();
  rec(
    "Two equally priced bids remain distinct",
    first.groups.length === 1 &&
      first.groups[0].bids.length === 2 &&
      first.groups[0].bids.every((r) => r.total === "3367.500250") &&
      bidA.id !== bidB.id,
  );
  for (const width of [1440, 1280, 768, 390, 320])
    for (const direction of ["ltr", "rtl"]) await noClip(p, width, direction);
  await noClip(p, 1280);
  await view(p, "two-independent-bids", true);
  rec(
    "Supplier cannot list competing prices",
    (await req(supplier, services + "/comparison/" + a.id)).status === 404,
  );
  const older = await open(team.owner, 390, 844);
  await older.goto(desk + "?sent=" + b1.id);
  await button(older, "Messages and bids").click();
  await older.getByRole("combobox", { name: "Action", exact: true }).selectOption("dispute");
  await field(older, "message").fill("Question about the first price");
  await txt(older, "Bid 1 · USD 12.750001").waitFor();
  const low = await place(other, b1.id, { previous: bidB, amount: "1", quantity: "1" });
  await clickFor(older, "Send dispute", "/" + b1.id + "/actions", 409);
  await older.locator(".desk-problem:visible").first().waitFor();
  rec(
    "Stale dispute cannot affect the new price",
    (await req(older, services + "/invitations/" + b1.id)).data.invitation.status === "quoted",
  );
  await view(older, "earlier-bid", true);
  await older.close();
  const mismatched = await compare();
  rec(
    "Wrong lot stays out of ranking",
    mismatched.groups[0].bids.length === 1 && mismatched.excluded[0].reasons.includes("Different quantity"),
  );
  const missing = await place(other, b1.id, { previous: low, amount: "2", all: false });
  const incomplete = await compare();
  rec(
    "Unspecified extras do not become zero",
    incomplete.excluded[0].offer.id === missing.id &&
      incomplete.excluded[0].reasons.includes("Incomplete lot charges"),
  );
  await view(p, "incomplete-cost", true);
  await p.goto(desk + "?sent=" + a1.id);
  await message(p, a1.id, "dispute", "Check the inspection charge.", true);
  rec("Dispute excludes bid until corrected", !(await compare()).groups.length);
  await button(supplier, "Refresh request").click();
  await place(supplier, a1.id, { amount: "10.00", previous: bidA });
  rec(
    "Correction leaves two immutable versions",
    (await req(supplier, services + "/inbox/" + a1.id)).data.offers.length === 2,
  );
  const renewal = await grant(one, ["reply", "cad", "price", "zip"], { renew: a1.id, sensitive: true });
  await button(supplier, "Refresh request").click();
  await supplier.locator(".desk-problem").waitFor();
  rec("Old invitation removed from the page", !(await button(supplier, "Make a bid").count()));
  await read(supplier, renewal);
  const cad = await download(supplier, "Download original CAD");
  rec(
    "Fresh approval exposes the exact CAD only to the intended account",
    createHash("sha256").update(cad).digest("hex") === tube &&
      (await req(other, services + "/inbox/" + renewal.id + "/cad/1")).status === 404,
  );
  rec(
    "Original cannot receive a reply",
    (
      await req(supplier, services + "/inbox/" + a1.id + "/offers", "POST", {
        line: 1,
        amount: "1.0",
        currency: "USD",
        lead_days: 1,
        idempotency_key: "reply-old",
      })
    ).status === 404,
  );
  await button(p, "Access history").click();
  await txt(p, "Cad · released").first().waitFor();
  await view(p, "delivery-log", true);
  const privateMarkers = [
    renewal.title,
    renewal.watermark,
    renewal.manifest_sha256,
    "Internal estimate shared",
    "Bid history",
  ];
  const cleared = async (tab) => {
    const desk = tab.locator(".desk");
    const text = await desk.textContent();
    return (
      privateMarkers.every((marker) => !text.includes(marker)) &&
      !(await desk.locator('form, .desk-selector, .desk-panel, input[name="amount"]').count()) &&
      !(await button(tab, "Refresh request").count()) &&
      !(await button(tab, "Download request ZIP").count()) &&
      !(await button(tab, "Download original CAD").count())
    );
  };
  const copies = [];
  for (const [kind, label, suffix, width] of [
    ["CAD", "Download original CAD", "/cad/1", 320],
    ["ZIP", "Download request ZIP", "/download.zip", 1280],
  ]) {
    const tab = await open(team.supplier, width, 844);
    await tab.goto(desk + "?received=" + renewal.id);
    await button(tab, "Make a bid").click();
    await field(tab, "amount").fill("9.876543");
    await button(tab, "Shared line").click();
    const draft = tab.locator('input[name="amount"]');
    const text = await tab.locator(".desk").textContent();
    rec(
      kind + " tab has the private request and draft",
      privateMarkers.every((s) => !!s && text.includes(s)) && (await draft.inputValue()) === "9.876543",
    );
    const endpoint = "/inbox/" + renewal.id + suffix;
    for (const [status, message] of [
      [409, "The file is on hold."],
      [503, "The file is unavailable."],
      [0, "Couldn’t download the file."],
    ]) {
      await tab.route(
        (url) => url.pathname.endsWith(endpoint),
        (route) => (status ? route.fulfill({ status, body: "" }) : route.abort("timedout")),
        { times: 1 },
      );
      await button(tab, label).click();
      await tab.getByRole("alert").filter({ hasText: message }).waitFor();
      rec(kind + " temporary failure preserves the draft at " + status, (await draft.inputValue()) === "9.876543");
    }
    const retried = await download(tab, label);
    rec(
      kind + " retry returns the approved file with the draft intact",
      (await draft.inputValue()) === "9.876543" &&
        (kind === "CAD"
          ? createHash("sha256").update(retried).digest("hex") === tube
          : unpackZip(retried, tube).manifest_sha256 === renewal.manifest_sha256),
    );
    const copy = { tab, kind, label, endpoint, width, downloads: 0 };
    tab.on("download", () => copy.downloads++);
    copies.push(copy);
  }
  await button(supplier, "Make a bid").click();
  await put(supplier, {
    amount: "9",
    currency: "USD",
    terms: "EXW",
    lead_days: "5",
    lead_basis: "calendar days",
    valid_until: date(3, 10),
  });
  await check(supplier, /I confirm this price/).check();
  await button(p, "Revoke request").click();
  await clickFor(p, "Confirm request revocation", "/invitations/" + renewal.id, 200, "DELETE");
  await note(p, "Request revoked.").waitFor();
  await clickFor(supplier, "Submit bid", "/offers", 404);
  await note(supplier, "Access to this request changed").waitFor();
  rec(
    "Open form cannot bypass revocation",
    (await req(supplier, services + "/inbox/" + renewal.id + "/cad/1")).status === 404,
  );
  await view(supplier, "closed-on-denial");
  rec(
    "Denied bid clears the form and request content immediately",
    !(await button(supplier, "Submit bid").count()) && (await cleared(supplier)),
  );
  for (const copy of copies) {
    const { tab, kind, label, endpoint, width } = copy;
    await clickFor(tab, label, endpoint, 404, "GET");
    await note(tab, "Access to this request changed").waitFor();
    await noClip(tab, width);
    await view(tab, "closed-on-" + kind.toLowerCase() + "-denial", true);
    rec(
      "Denied " + kind + " download clears the request and draft without a file",
      !copy.downloads && (await cleared(tab)),
    );
    await tab.close();
  }
  const sibling = await req(other, services + "/inbox/" + b1.id);
  rec(
    "Revoking one request leaves the other facility's manifest unchanged",
    sibling.status === 200 && sibling.data.invitation.manifest_sha256 === b1.manifest_sha256,
  );
  for (const [account, kind] of [
    [team.owner, "sent"],
    [team.another, "received"],
  ]) {
    const tab = await open(account, 390, 844);
    await tab.clock.install();
    await tab.goto(desk + "?" + kind + "=" + b1.id);
    await button(tab, "Messages and bids").click();
    await tab.getByRole("combobox", { name: "Action", exact: true }).waitFor();
    await tab.clock.fastForward(4 * 86400000);
    await tab
      .getByText(/Expiry reached on this device/)
      .first()
      .waitFor();
    rec(
      "Open " + kind + " tab blocks actions at the displayed end time",
      !(await button(tab, "Send question").count()) &&
        !(await button(tab, "Correct bid").count()) &&
        !(await link(tab, "Record this bid").count()),
    );
    await noClip(tab, 390);
    await view(tab, "expired-" + kind, true);
    await tab.close();
  }
  await message(other, b1.id, "withdraw", "No capacity for this lot.");
  rec(
    "Withdrawn request removed from inbox",
    (await req(other, services + "/inbox")).data.invitations.length === 0,
  );
  const fresh = await grant(two, ["reply"], { renew: b1.id });
  await read(other, fresh);
  await message(other, fresh.id, "decline", "We cannot take a new order.");
  const closed = (await req(p, services + "/invitations/" + fresh.id)).data;
  rec(
    "Decline closes supplier access and survives one interrupted response",
    closed.invitation.status === "declined" &&
      closed.actions.length === 1 &&
      (await req(other, services + "/inbox/" + fresh.id)).status === 404,
  );
  await p.goto(desk + "?sent=" + b1.id);
  await note(p, "A newer request replaced this one").waitFor();
  rec("Old request offers no duplicate replacement", !(await link(p, "Review replacement").count()));
  await p.goto(desk + "?tab=contacts");
  await heading(p, "Current approvals · 2").waitFor();
  const person = p.locator(".desk-list li").filter({ hasText: "Workshop A" });
  await button(person, "Revoke contact").click();
  await clickFor(p, "Confirm contact revocation", "/contacts/" + one.id, 200, "DELETE");
  await heading(p, "Current approvals · 1").waitFor();
  rec(
    "Contact removed without affecting other facility",
    !(await p.locator(".desk-list").innerText()).includes("Workshop A"),
  );
});
