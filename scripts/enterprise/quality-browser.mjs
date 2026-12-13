import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { approvedUse } from "./approved-use.mjs";
import { checkWorkspace } from "./workspace-browser.mjs";

const route = "/app/decisions/quality";
const date = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

await checkWorkspace(async (workspace) => {
  const { p, team, open, button, txt, rec, view, req, clickFor, noClip, link } = workspace;
  const { approved, field, put } = await approvedUse(workspace);
  const q = await open(team.quality);
  const check = async (page, label) => {
    await txt(page, label).first().waitFor();
    await page.evaluate(() => window.scrollTo(0, 0));
  };
  const show = async (page, name) => {
    await page.evaluate(() => window.scrollTo(0, 0));
    await view(page, name);
  };
  const modes = async (page, label) => {
    for (const [width, dir] of [
      [320, "ltr"],
      [390, "rtl"],
      [640, "ltr"],
      [1280, "ltr"],
    ]) {
      await page.locator("html").evaluate((el, w) => {
        el.style.fontSize = w === 640 ? "200%" : "";
      }, width);
      await noClip(page, width, dir);
      await show(page, label + "-" + width);
    }
  };
  const issue = "قطعة قياس · 圆环 · Rev B · 2026-12 · 00541";
  const spec = "Drawing 27B · Fixture boundary validation";
  await p.goto(route);
  await check(p, "No quality records yet");
  await show(p, "quality-empty");
  await link(p, "Request a certificate").click();
  await field(p, "usage").selectOption(approved.id);
  await put(p, {
    lot: issue,
    specification: spec,
    quantity: "40",
    reason: "Certificate missing from lot packet.",
  });
  await view(p, "request-before");
  const opened = await clickFor(p, "Create request", "/quality/cases", 201);
  rec("lot starts missing with no release power", opened.status === "missing" && !opened.release_authorized);
  await check(p, "Certificate missing");
  const path = route + "?case=" + opened.id;
  const api = "quality/cases/" + opened.id;
  const events = api + "/events";
  await show(p, "request-after");
  const invalid = await req(p, events, "POST", {
    expected_version: 1,
    command_id: randomUUID(),
    action: "exception",
    quantity: 41,
    reason: "Out of range check",
    expires: date(1),
  });
  rec("quantity above the lot is denied", invalid.status === 422);
  await button(p, "Request exception").click();
  await put(p, {
    quantity: "3",
    expires: date(3),
    reason: "Limit to three pieces during a document replacement.",
  });
  const proposal = await clickFor(p, "Submit exception request", events, 201);
  rec(
    "bounded request needs independent decision",
    proposal.status === "pending" && !proposal.can_accept && proposal.exception.quantity === 3,
  );
  await check(p, "Awaiting quality review");
  await show(p, "exception-pending");
  const review = async () => {
    await q.goto(path);
    await button(q, "Accept review").focus();
    await q.keyboard.press("Enter");
    await put(q, { reason: "I checked this lot and the requested dates." });
    await q.getByRole("checkbox", { name: /independently checked/ }).check();
    return clickFor(q, "Record acceptance", events, 201);
  };
  const limited = await review();
  rec(
    "exception never becomes a qualified certificate",
    limited.status === "exception" && !limited.eligible && !limited.release_authorized,
  );
  await check(q, "Bounded exception");
  await show(q, "exception-approved");
  await p.goto(path);
  await button(p, "Request replacement").click();
  await put(p, { reason: "Replace the missing material certificate." });
  const replaced = await clickFor(p, "Confirm replacement request", events, 201);
  rec("replacement retires prior exception", replaced.status === "missing" && !replaced.exception);
  await check(p, "Certificate missing");
  const document = Buffer.from("Synthetic inspection for practice lot.\n");
  const hash = createHash("sha256").update(document).digest("hex");
  const issuer = "Prüfzentrum für Maßkontrolle und Werkstoffnachweise · قسم ضبط الجودة · 有限责任公司";
  const reference = "QUALITY-INSPECTION-REPORT-2026-12-DEMO-00017-PLANT-NORTH-B-".repeat(4).slice(0, 180);
  const evidence = async (measured, inspected = date(-3)) => {
    await button(p, "Submit evidence").click();
    await put(p, {
      reference,
      issuer,
      issued: date(-2),
      expires: date(18),
      inspection_plan: "P1",
      inspected,
      characteristic: "Length",
      samples: "3",
      unit: "mm",
      lower: "12.0",
      measured,
      upper: "12.2",
      reason: "Check against the length tolerance.",
    });
    await field(p, "first_article").selectOption("pass");
    await p
      .locator("form input[type=file]")
      .setInputFiles({ name: "synthetic.txt", mimeType: "text/plain", buffer: document });
    await p.waitForFunction(
      (hash) => window.document.querySelector("input[name=sha256]")?.value === hash,
      hash,
    );
    rec("local browser hash matches original bytes", (await field(p, "sha256").inputValue()) === hash);
    if (measured === "12.3") {
      await noClip(p, 320);
      await view(p, "measurement-small", true);
      await noClip(p, 1280);
    }
    return clickFor(p, "Send for review", events, 201);
  };
  const tooEarly = await evidence("12.1", date(-1));
  const dateHold = "Inspection date is after the certificate issue date.";
  rec(
    "inspection after issue holds the certificate",
    tooEarly.status === "held" && !tooEarly.eligible && tooEarly.reasons.includes(dateHold),
  );
  await check(p, dateHold);
  await show(p, "inspection-after-issue");
  const failed = await evidence("12.3");
  rec("failed inspection holds lot", failed.status === "held" && !failed.eligible);
  await check(p, "Measurement outside the declared limits.");
  await show(p, "measurement-failed");
  await q.goto(path);
  await check(q, "Quality hold");
  rec("quality reviewer cannot waive failed inspection", (await button(q, "Accept review").count()) === 0);
  const fixed = await evidence("12.1");
  rec("corrected result still awaits another person", fixed.status === "pending" && !fixed.eligible);
  await check(p, "Awaiting quality review");
  await show(p, "measurement-fixed");
  const own = await req(p, events, "POST", {
    expected_version: fixed.version,
    command_id: randomUUID(),
    action: "accept",
    reason: "Attempt self review",
  });
  rec("author cannot review own certificate", own.status === 403);
  const accepted = await review();
  rec("independent grant makes certificate current", accepted.eligible && accepted.status === "current");
  await check(q, "Current certificate");
  await modes(q, "quality-current");
  await view(q, "quality-full", true);
  const [download] = await Promise.all([q.waitForEvent("download"), button(q, "Download evidence").click()]);
  const raw = fs.readFileSync(await download.path(), "utf8");
  const proof = JSON.parse(raw);
  rec(
    "export binds the exact decision to the lot",
    proof.id === opened.id &&
      proof.scope.lot === issue &&
      proof.certificate.sha256 === hash &&
      proof.version === accepted.version &&
      proof.reason === accepted.reason,
  );
  rec(
    "export omits commercial and geometry context",
    !raw.includes("buy_price") &&
      !raw.includes("mesh_hash") &&
      !raw.includes("supplier_id") &&
      !raw.includes("@example.test"),
  );
  await q.locator("summary").filter({ hasText: "Review history" }).click();
  const oldLink = link(q, "View version " + failed.version);
  rec("history exposes the failed measurement independently", (await oldLink.count()) === 1);
  await oldLink.click();
  await check(q, "Historical version. A newer record replaced it.");
  await check(q, "12.3 mm");
  rec(
    "historical review is read-only",
    (await button(q, "Accept review").count()) === 0 && (await button(q, "Submit evidence").count()) === 0,
  );
  await show(q, "history-failure");
  const [past] = await Promise.all([q.waitForEvent("download"), button(q, "Download evidence").click()]);
  const frozen = JSON.parse(fs.readFileSync(await past.path(), "utf8"));
  rec(
    "export retrieves the exact superseded submission",
    frozen.version === failed.version &&
      frozen.historical &&
      !frozen.eligible &&
      frozen.certificate.measured === "12.3" &&
      frozen.snapshot_sha256 === failed.snapshot_sha256,
  );
  rec(
    "issuer authenticity remains unverified",
    frozen.provenance === "member_reference" && !frozen.issuer_authenticated,
  );
  await link(q, "Open latest version").click();
  await check(q, "Current certificate");
  await p.goto(route);
  await button(p, "Eligible certificates").click();
  await check(p, "Current certificate");
  await show(p, "eligible-list");
  for (const account of [team.outside, team.viewer]) {
    const foreign = await open(account);
    rec("unassigned reader denied export", (await req(foreign, api + "/export")).status === 404);
    await foreign.context().close();
  }
  const changed = await req(p, "usages/" + approved.id, "PATCH", {
    command_id: randomUUID(),
    expected_version: approved.version,
    requirements: { tolerance_class: "precision", quality: { lot: "0003", specification: "QA-検具-B" } },
  });
  rec("specification revision accepted", changed.status === 200);
  await button(p, "Refresh list").click();
  await check(p, "No eligible certificates on this page");
  await q.reload();
  await check(q, "Revision changed");
  await show(q, "quality-reopened");
  rec("changed revision loses eligibility", !(await req(q, api)).data.eligible);
  const scoped = route + "?usage=" + approved.id;
  await q.goto(scoped);
  await check(q, "Revision changed");
  rec(
    "quality reviewer without write rights cannot open a request",
    (await link(q, "Request a certificate").count()) === 0,
  );
  await p.goto(scoped);
  await check(p, "Revision changed");
  await link(p, "Request a certificate").click();
  await field(p, "lot").waitFor();
  rec(
    "declared scope prefills the exact use outside the generic queue",
    (await field(p, "usage").inputValue()) === approved.id &&
      (await field(p, "lot").inputValue()) === "0003" &&
      (await field(p, "specification").inputValue()) === "QA-検具-B" &&
      (await field(p, "quantity").inputValue()) === String(approved.requirements.quantity),
  );
  await put(p, { reason: "Review newly required lot." });
  await modes(p, "request-scoped");
  const bound = await clickFor(p, "Create request", "/quality/cases", 201);
  rec(
    "request records the declared scope on the new revision",
    bound.usage_id === approved.id &&
      bound.usage_version === changed.data.version &&
      bound.scope.lot === "0003" &&
      bound.scope.specification === "QA-検具-B",
  );
  await p.goto(route + "?usage=!broken");
  await check(p, "Invalid quality record link");
  rec("malformed scope cannot show unrelated cases", (await link(p, "Open record").count()) === 0);
});
