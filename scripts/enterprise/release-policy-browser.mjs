// Synthetic source and disposable loopback users only. Never retain bearer URLs or API bytes.
import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(async ({ p, rec, open, req, tube, button, by, tubeBytes, noClip, view, clickFor }) => {
  const api = new URL(process.env.API_URL);
  if (!["127.0.0.1", "localhost"].includes(api.hostname)) throw Error("Local policy lab only");
  const url = "/app/decisions/controls";
  const navigate = async (page) => {
    await page.goto(url);
    await page.getByRole("heading", { name: "Organization controls" }).waitFor();
  };
  await p.goto("/app/check");
  await by(p, "Choose a CAD file to check").setInputFiles({
    name: "demo-ring.stl",
    mimeType: "model/stl",
    buffer: tubeBytes,
  });
  const [cost] = await Promise.all([
    p.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/api/proxy/validate/cost"), {
      timeout: 120000,
    }),
    button(p, "Check it").click(),
  ]);
  rec("A real cost decision created the file", cost.ok());
  await p.locator("section.prog").getByRole("heading", { name: "Checked", exact: true }).waitFor();
  const name = "操作 – ألفا " + "長".repeat(120);
  const entry = await req(p, "part-context/" + tube, "PUT", { program: name });
  rec("Original program saved", entry.status === 200);
  const rows = (await req(p, "cost-decisions?mesh_hash=" + tube)).data.cost_decisions;
  const part = "cost-decisions/" + rows.find((r) => r.filename === "demo-ring.stl").id + "/share";
  const create = () => req(p, part, "POST", { include_cad: true });
  const first = await create();
  rec("Legacy share created", first.status === 200);
  const bytesStatus = async () => {
    const target = new URL(first.data.share_url + "/cad", api);
    if (target.origin !== api.origin) throw Error("Expected local supplier link");
    const response = await fetch(target, { redirect: "error" });
    const data = Buffer.from(await response.arrayBuffer());
    return [response.status, data.equals(tubeBytes)];
  };
  const [active, same] = await bytesStatus();
  rec("Anonymous download returns exactly the source before policy activation", active === 200 && same);
  await navigate(p);
  const stale = await open();
  await navigate(stale);
  const names = p.getByLabel(/^Protected programs/);
  const confirm = p.getByLabel(/^I understand that affected/);
  const save = (status = 200, page = p) =>
    clickFor(page, "Save policy", "/tenant-controls/profile", status, "PUT");
  await p.getByLabel(/^I accept legal ownership/).check();
  await names.fill(name + "\n" + name);
  await confirm.check();
  await save(422);
  rec("Duplicate rule retained for correction", (await names.inputValue()).split("\n").length === 2);
  await names.fill(name);
  await button(p, "Save policy").click();
  rec(
    "Program change requires acknowledgement",
    !(await confirm.isChecked()) && (await req(p, "tenant-controls")).data.version === 0,
  );
  for (const [width, direction] of [
    [320, "ltr"],
    [390, "rtl"],
    [768, "ltr"],
    [1340, "ltr"],
  ]) {
    await noClip(p, width, direction);
    await names.focus();
    await view(p, "program-" + width);
  }
  await confirm.check();
  const saved = await save();
  rec(
    "Version and multilingual name persisted",
    saved.version === 1 && saved.profile.named_only_programs[0] === name,
  );
  await stale.getByLabel(/^I accept legal ownership/).check();
  await save(409, stale);
  const [off, hidden] = await bytesStatus();
  rec("Existing CAD link closed after policy and stale save", [404, 410].includes(off) && !hidden);
  rec("New legacy share denied", (await create()).status === 409);
  await navigate(p);
  rec("Owner sees exact policy after reload", (await names.inputValue()) === name);
  await names.fill("");
  await confirm.check();
  const removed = await save();
  rec("Explicit rollback advances version", removed.version === 2 && !removed.profile.named_only_programs.length);
  rec("Rollback keeps old link off", [404, 410].includes((await bytesStatus())[0]));
  const renewed = await req(p, part, "POST", { include_cad: true, quantity: 1_000_000 });
  rec("Only a new link grants access", renewed.status === 200 && renewed.data.share_url !== first.data.share_url);
  // Answer the new request inside the disposable lab. Keep the temporary address out of the record.
  const target = new URL(renewed.data.share_url, api);
  if (target.origin !== api.origin) throw Error("Expected local supplier request");
  const request = await (await fetch(target, { redirect: "error" })).json();
  rec("The new request fixes the quantity at one million", request.quote_enabled && request.quantity === 1_000_000);
  const shop = "Fixture shop · 長崎 · القاهرة";
  const reply = await fetch(new URL(target.pathname + "/quote", api), {
    method: "POST", redirect: "error", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ unit_cost_usd: 0.004, shop_name: shop, process: request.process || "sheet_metal", lead_days: 7 }),
  });
  rec("A sub-cent reply is recorded for the requested quantity", reply.ok && (await reply.json()).quantity === request.quantity);
  rec("New link closed", (await req(p, part, "DELETE")).status === 200);
  await view(p, "rolled-back");

  await p.goto("/app/account/notifications");
  await p.getByRole("button", { name: /^Unread\b/ }).click();
  const alert = p.getByRole("button").filter({ hasText: shop });
  await alert.click();
  const openReply = p.getByRole("link", { name: /^Open notification:/ }).first();
  const route = "/app/shop/actuals?view=replies";
  const group = p.getByRole("link", { name: "Review replies" });
  await group.waitFor();
  rec("The unread quote keeps its price and offers a direct route to replies",
    /— \$0\.004 each at 1,000,000(?:\D|$)/.test(await alert.innerText()) && (await openReply.getAttribute("href")) === route &&
      (await group.getAttribute("href")) === route);
  await view(p, "buyer-alert");
  await openReply.click();
  const replies = p.locator(".supplier-replies");
  const row = replies.getByRole("article").filter({ hasText: shop });
  await row.waitFor();
  const location = new URL(p.url());
  rec("The buyer opens an unverified reply with the original quantity and price",
    location.pathname + location.search + location.hash === route &&
      await row.getByText("$0.004 each", { exact: true }).isVisible() &&
      await row.getByText("1,000,000 parts", { exact: true }).isVisible() &&
      (await p.getByRole("heading", { name: "Unverified quotes" }).isVisible()));
  await row.locator("summary").click();
  await row.getByText(/Supplier lead time · 7 days/).waitFor();
  await noClip(p, 1340);
  await view(p, "buyer-replies");
  await noClip(p, 320);
  rec("Part and quote details fit a narrow screen", await replies.evaluate((el) =>
    Array.from(el.querySelectorAll("article, h3, p, summary")).every((item) => item.scrollWidth <= item.clientWidth + 1)));
  await view(p, "buyer-replies-320");
  const search = replies.getByRole("searchbox", { name: "Find a shop, part or quantity" });
  await search.fill("No matching shop".repeat(50));
  await replies.getByText("No matching replies.").waitFor();
  rec("An empty reply search removes the prior details", !(await row.count()));
  await search.fill("القاهرة");
  await row.waitFor();
  rec("A shop search recovers the original reply", (await row.count()) === 1);
  await p.getByRole("link", { name: "All actual costs" }).click();
  const jobs = p.getByRole("region", { name: "Logged actuals" });
  await jobs.getByRole("link", { name: "Supplier replies" }).waitFor();
  const logged = jobs.locator(".tr").filter({ hasText: shop });
  rec("The same sub-cent quote stays excluded in actual costs",
    await logged.locator(".num").filter({ hasText: /^Cost each\s*\$0\.004$/ }).isVisible() &&
      await logged.locator(".num").filter({ hasText: /^Quantity\s*1000000$/ }).isVisible() &&
      await logged.getByText("Unverified", { exact: true }).isVisible());
  await jobs.getByRole("link", { name: "Supplier replies" }).click();
  await row.waitFor();
  await noClip(p, 390);
  await view(p, "buyer-replies-390");
});
