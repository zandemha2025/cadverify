// Cross-check a quality declaration from the decision queue through the saved requirements and its history.
import { checkWorkspace } from "./workspace-browser.mjs";
import { approvedUse } from "./approved-use.mjs";

await checkWorkspace(async (workspace) => {
  const { p, rec, by, txt, view, button, req, link, noClip } = workspace;
  const { approved } = await approvedUse(workspace);
  const endpoint = "usages/" + approved.id;
  const screen = "/app/decisions?usage=" + approved.id;
  const toggle = by(p, "Require inspection of a specific lot");
  const quantity = by(p, "Order quantity");
  const lot = by(p, "Inspection lot");
  const specification = by(p, "Inspection specification");
  const edit = async () => {
    await button(p, "Requirements").click();
    await button(p, "Edit requirements").click();
  };
  const save = async () => {
    const [response] = await Promise.all([
      p.waitForResponse((r) => r.request().method() === "PATCH" && new URL(r.url()).pathname.endsWith(endpoint)),
      button(p, "Save revision").click(),
    ]);
    rec("Saving requirements returned 200", response.status() === 200);
    await button(p, "Edit requirements").waitFor();
    return response.json();
  };
  await p.goto(screen);
  await edit();
  rec("A saved use can be bound to its inspection lot", await toggle.isVisible());
  rec("No inspection lot is silently invented", !(await toggle.isChecked()));
  await toggle.check();
  await lot.fill("0003");
  await specification.fill("    ");
  await quantity.fill("");
  await button(p, "Save revision").click();
  rec("A quantity is required for the declared lot", await quantity.evaluate((e) => e.validity.valueMissing));
  await quantity.fill("250");
  await button(p, "Save revision").click();
  rec(
    "A whitespace-only specification cannot advance the use",
    (await specification.evaluate((e) => !e.checkValidity())) && (await req(p, endpoint)).data.version === 1,
  );
  await specification.fill("QA-検具-B");
  await noClip(p, 320, "rtl");
  await lot.focus();
  await view(p, "inspection-order");
  let row = await save();
  rec(
    "Leading zeros and exact specifications survive the save",
    row.requirements?.quality?.lot === "0003" &&
      row.requirements.quality.specification === "QA-検具-B" &&
      row.version === 2 &&
      row.decision?.release_ready !== true,
  );
  await p.reload();
  const quality = link(p, "Review quality evidence");
  await quality.waitFor();
  rec(
    "The inspection action targets this exact use",
    (await quality.getAttribute("href")) === "/app/decisions/quality?usage=" + approved.id,
  );
  rec(
    "The earlier reviewed snapshot has lost its supplier release action",
    (await link(p, "Review supplier access").count()) === 0,
  );
  await quality.focus();
  await view(p, "inspection-link");
  await edit();
  rec(
    "Reopening a bound record retains the inspection scope",
    (await toggle.isChecked()) &&
      (await lot.inputValue()) === "0003" &&
      (await specification.inputValue()) === "QA-検具-B",
  );
  await lot.fill("0017");
  await toggle.uncheck();
  await toggle.check();
  rec("Undo retains unsaved typing", (await lot.inputValue()) === "0017");
  await toggle.uncheck();
  await txt(
    p,
    "Saving removes the inspection requirement from this revision. Existing evidence stays in history.",
  ).waitFor();
  row = await save();
  rec("Explicit removal starts a new revision", !row.requirements.quality && row.version === 3);
  await button(p, "History").click();
  await p.locator("summary").filter({ hasText: "Requirements v2" }).click();
  await p.locator(".desk-old").filter({ hasText: "0003" }).first().scrollIntoViewIfNeeded();
  await noClip(p, 390, "ltr");
  await view(p, "inspection-history");
  rec(
    "History still contains the earlier specification",
    (await req(p, endpoint + "/history")).data.requirements[1].requirements.quality.specification === "QA-検具-B",
  );
});
