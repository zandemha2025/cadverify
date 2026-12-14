// The ordinary app must work with every exercise switch off. Use a fresh, non-admin account.
import assert from "node:assert/strict";
import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(async ({ team, open, button, by, link, req, view, rec, clickFor, noClip }) => {
  const member = await open(team.editor, 390, 844);
  const path = "/app/decisions/planning";
  const endpoint = "/planning/quantity-check";
  const writes = [];
  member.on("request", (request) => {
    const target = new URL(request.url()).pathname;
    if (target.includes("/planning/") && request.method() !== "GET") writes.push(target);
  });
  await member.goto("/app/decisions");
  await link(member, "Check quantities").waitFor();
  await view(member, "entry", true);
  const [catalog] = await Promise.all([
    member.waitForResponse(r => new URL(r.url()).pathname.endsWith("/planning/examples")),
    link(member, "Check quantities").click(),
  ]);
  assert.equal(new URL(member.url()).pathname, path);
  assert.equal(catalog.status(), 200);
  assert.deepEqual(await catalog.json(), []);
  const panel = member.getByRole("region", { name: "Check quantities", exact: true });
  const status = panel.getByRole("status");
  const mode = by(panel, "Calculation");
  const send = button(panel, "Check quantities");
  await send.waitFor();
  await member.getByRole("navigation", {name:"Scenario library"}).waitFor();
  rec("One click reaches blank quantities without a training invitation",
    !await member.locator("a[href*='?example='],a[href*='?exercise=']").count()
    && !await member.getByText(/supplied numbers|try spare parts|planning exercises|synthetic example/i).count()
    && await panel.locator("input").evaluateAll(fields => fields.length === 3 && fields.every(field => !field.value)));
  for (const suffix of ["samples/spares", "samples/tooling", "examples/spares-replay?calculate=true"]) {
    const res = await req(member, "planning/" + suffix);
    rec("Direct exercise route unavailable outside the workshop " + suffix, res.status === 404);
  }
  await view(member, "ordinary-empty-390", true);

  await send.click();
  await panel.getByRole("alert").waitFor();
  rec("Blank counts do not silently become zeros", writes.length === 0 && !await status.count());
  await by(panel, "Pieces on hand").fill("10");
  await by(panel, "Reserved pieces").fill("2");
  await by(panel, "Additional demand").fill("11");
  const stock = await clickFor(member, "Check quantities", endpoint);
  await status.waitFor();
  assert.deepEqual(stock, {kind:"stock", result:{available:8, gap:3}});
  rec("Stock reports three missing pieces", await status.innerText() === "8 pieces available. 3 pieces short.");
  await noClip(member, 320);
  await view(member, "ordinary-stock-320", true);
  await mode.selectOption("pairs");
  await by(panel, "Usable pairs needed").fill("61");
  await by(panel, "Expected yield (%)").fill("90");
  const pairs = await clickFor(member, "Check quantities", endpoint);
  await status.waitFor();
  assert.deepEqual(pairs, {kind:"pairs", result:{starts:68, short_starts:null}});
  rec("Unknown capacity stays unknown", await status.innerText() === "68 starts needed. Capacity unknown.");
  await by(panel, "Available starts (optional)").fill("65");
  rec("Editing clears the previous answer", !await status.count());
  const limited = await clickFor(member, "Check quantities", endpoint);
  await status.waitFor();
  assert.deepEqual(limited, {kind:"pairs", result:{starts:68, short_starts:3}});
  rec("Provided capacity leaves three starts to find", await status.innerText() === "68 starts needed. 3 starts over capacity.");
  await noClip(member, 1440);
  await view(member, "ordinary-pairs-1440", true);
  await button(panel, "Clear quantities").click();
  await mode.selectOption("stock");
  rec("Clearing also drops the inactive draft",
    !await status.count() && await panel.locator("input").evaluateAll(fields => fields.length === 3 && fields.every(f => !f.value)));
  const history = await req(member, "planning/scenarios?offset=0&limit=25");
  rec("Only the three requested calculations ran and no scenario was saved",
    writes.length === 3 && writes.every(p => p.endsWith(endpoint)) &&
    history.status === 200 && history.data.scenarios.length === 0);
  await member.context().close();
});
