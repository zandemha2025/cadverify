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
  const renewed = await create();
  rec("Only a new link grants access", renewed.status === 200 && renewed.data.share_url !== first.data.share_url);
  rec("New link closed", (await req(p, part, "DELETE")).status === 200);
  await view(p, "rolled-back");
});
