import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkWorkspace } from "./workspace-browser.mjs";
import { approvedUse } from "./approved-use.mjs";

async function queueJourney(workspace) {
  const { p: desktop, team, rec, view, link, button, txt, dir, req, open, zoom } = workspace;
  const { approved } = await approvedUse(workspace);
  const p = await open(team.owner);
  const root = fileURLToPath(new URL("../../", import.meta.url));
  execFileSync(
    process.env.PYTHON || path.join(root, "backend/.venv/bin/python"),
    ["../scripts/enterprise/queue_fixture.py", String(team.owner.id), approved.id],
    {
      cwd: path.join(root, "backend"),
      env: { ...process.env, PYTHONPATH: [".", process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) },
    },
  );
  const queue = "/app/decisions";
  const change = "The use you opened is no longer on this page. The queue or your access may have changed.";
  const returnByKeyboard = async (page, label, frame, action) => {
    await link(page, "Work queue").last().focus();
    await page.keyboard.press("Enter");
    const notice = page.getByRole("status").filter({ hasText: change });
    await notice.waitFor();
    const readable = await notice.evaluate((node) => {
      const { top, bottom, left, right } = node.getBoundingClientRect();
      return (
        document.activeElement === node &&
        document.documentElement.scrollWidth <= innerWidth &&
        top >= 0 &&
        bottom <= innerHeight &&
        left >= 0 &&
        right <= innerWidth &&
        node.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2)) &&
        [node, ...node.children].every((part) => part.scrollWidth <= part.clientWidth + 1)
      );
    });
    await view(page, frame);
    rec(label + " focuses a readable queue update", readable);
    await page.keyboard.press("Tab");
    rec(
      label + " reaches the next permitted action with Tab",
      await link(page, action).evaluate((node) => {
        const bounds = node.getBoundingClientRect();
        return document.activeElement === node && bounds.top >= 0 && bounds.bottom <= innerHeight;
      }),
    );
  };
  const docs = p.locator("[data-entry]");
  const settled = () =>
    p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  // Validate the whole disposable workload before starting any timers. IDs differ between runs.
  const all = await req(p, "usages?limit=1");
  const drafts = [];
  for (const offset of [0, 500]) {
    const batch = await req(p, "usages?limit=500&offset=" + offset + "&status=draft&site=Plant%20North");
    if (batch.status !== 200 || batch.data.count !== 999) throw Error("Incomplete draft fixture");
    drafts.push(...batch.data.items);
  }
  const anchor = await req(p, "usages?limit=50&offset=500&status=draft&site=Plant%20North");
  const variants = ["Größenanpassung", "測定具", "وحدة القياس"];
  rec(
    "A thousand uses include 999 drafts of one drawing",
    all.status === 200 &&
      all.data.count === 1000 &&
      approved.status === "reviewed" &&
      approved.design_id &&
      approved.requirements_hash &&
      drafts.length === 999 &&
      anchor.status === 200 &&
      anchor.data.count === 999 &&
      anchor.data.items.length === 50 &&
      anchor.data.items.every((row, i) => row.id === drafts[500 + i].id) &&
      new Set([approved.id, ...drafts.map((row) => row.id)]).size === 1000 &&
      drafts.every(
        (row, index) =>
          row.design_id === approved.design_id &&
          row.requirements_hash === approved.requirements_hash &&
          row.version === 1 &&
          row.site === "Plant North" &&
          row.status === "draft" &&
          row.occurrence === "Gauge " + String(index + 1).padStart(4, "0") &&
          row.variant === variants[(index + 1) % 3],
      ),
  );
  const page = anchor.data.items;
  const record = page[37];
  const chosen = p.locator('[data-entry="' + record.id + '"]');
  const route = queue + "?site=Plant%20North&status=draft&offset=500";
  const selected = (id) => {
    const url = new URL(p.url());
    const params = url.searchParams;
    return (
      url.pathname === queue &&
      params.get("status") === "draft" &&
      params.get("site") === "Plant North" &&
      params.get("offset") === "500" &&
      params.get("usage") === id
    );
  };
  const restored = () =>
    chosen.evaluate(
      (node, ids) => {
        const rows = [...document.querySelectorAll("[data-entry]")];
        const { top, bottom, left, right } = node.getBoundingClientRect();
        return (
          document.activeElement === node &&
          node.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2)) &&
          rows.length === ids.length &&
          rows.every((row, i) => row.dataset.entry === ids[i])
        );
      },
      page.map((r) => r.id),
    );
  const detail = async () => {
    await button(p, "History").waitFor();
    await p.locator(".desk-context").filter({ hasText: record.occurrence }).first().waitFor();
    await settled();
    return selected(record.id);
  };
  const results = {
    revision: process.env.PROOFSHAPE_BUILD_ID,
    run_id: process.env.GITHUB_RUN_ID ?? null,
    attempt: process.env.GITHUB_RUN_ATTEMPT ?? null,
    fixture: { rows: all.data.count, drafts: drafts.length, route, page_size: page.length, occurrence: record.occurrence },
    environment: {
      platform: process.platform,
      arch: process.arch,
      cores: availableParallelism(),
      chromium: p.context().browser().version(),
      node: process.versions.node,
    },
    trials: [],
  };
  const elapsed = (start) => Math.round((performance.now() - start) * 1000) / 1000;
  const run = async (width, index) => {
    const reload = index === 6;
    const mode = reload ? "history" : "link";
    await p.setViewportSize({ width, height: 805 });
    const start = performance.now();
    await p.goto(route, { waitUntil: "commit" });
    await chosen.waitFor();
    await settled();
    const ready = elapsed(start);
    await chosen.evaluate((row) => row.scrollIntoView({ block: "center" }));
    await chosen.focus();
    await settled();
    const before = selected(null) && (await restored());
    const enter = performance.now();
    await p.keyboard.press("Enter");
    const opened = await detail();
    const select = elapsed(enter);
    let refreshed = null;
    if (reload) {
      await p.reload();
      refreshed = await detail();
    }
    const back = performance.now();
    if (mode === "link") await link(p, "Work queue").last().click();
    else await p.goBack();
    await chosen.waitFor();
    await settled();
    const after = selected(null) && (await restored());
    const restore = elapsed(back);
    const ms = { ready, select, restore };
    results.trials.push({ width, index, mode, before, opened, refreshed, after, ms });
    fs.writeFileSync(dir + "/queue-1000.json", JSON.stringify(results, null, 2));
    rec(
      width + "px retains the exact selection and filters after " + mode + (reload ? " and reload" : ""),
      before && opened && (!reload || refreshed) && after && Object.values(ms).every((t) => Number.isFinite(t) && t > 0),
    );
  };
  for (const width of [1280, 320]) {
    // Warm up once. The reload and history return are separate from the five warm link trials.
    for (let i = 0; i < 7; i++) await run(width, i);
    await view(p, "return-" + width);
  }
  rec(
    "Each width retains one draft through five warm trials and a separate reload",
    [1280, 320].every((width) => {
      const trials = results.trials.filter((row) => row.width === width);
      return (
        trials.length === 7 &&
        trials.slice(1, 6).every((row) => row.mode === "link" && row.before && row.opened && row.after) &&
        trials[6].refreshed &&
        trials[6].after
      );
    }),
  );
  await desktop.goto(route);
  const moved = desktop.locator('[data-entry="' + record.id + '"]');
  await moved.waitFor();
  const sizing = await zoom(2);
  fs.writeFileSync(dir + "/queue-zoom.json", JSON.stringify(sizing, null, 2));
  await moved.focus();
  await desktop.keyboard.press("Enter");
  await button(desktop, "History").waitFor();
  const updated = await req(p, "usages/" + record.id, "PATCH", {
    command_id: crypto.randomUUID(),
    expected_version: record.version,
    requirements: { quantity: record.requirements.quantity + 1 },
  });
  rec(
    "A second session revises the open draft",
    updated.status === 200 && updated.data.version === record.version + 1,
  );
  await returnByKeyboard(desktop, "200% moved draft", "queue-moved-zoom", "Open the first matching page");
  const kept = new URL(desktop.url()).searchParams;
  rec(
    "A moved draft leaves 50 accessible rows on the original filtered page",
    (await desktop.locator("[data-entry]").count()) === 50 &&
      !(await moved.isVisible()) &&
      kept.get("offset") === "500" &&
      kept.get("status") === "draft" &&
      kept.get("site") === "Plant North" &&
      !kept.has("usage"),
  );
  await desktop.keyboard.press("Enter");
  await moved.waitFor();
  const recovered = new URL(desktop.url()).searchParams;
  rec(
    "Keyboard recovery finds the revised draft under the same filters",
    !recovered.has("offset") &&
      recovered.get("status") === "draft" &&
      recovered.get("site") === "Plant North" &&
      (await moved.locator("small").first().innerText()).endsWith("v" + updated.data.version) &&
      (await moved.evaluate((row) => {
        const { top, bottom } = row.getBoundingClientRect();
        return document.activeElement === row && top < innerHeight && bottom > 0;
      })) &&
      !(await desktop.getByRole("status").filter({ hasText: change }).count()),
  );
  await view(desktop, "queue-recovered-zoom");
  await zoom(1);
  await p.goto(queue + "?offset=950&status=reviewed");
  await txt(p, "No more uses on this page").waitFor();
  rec(
    "A stale offset cannot display a reversed item range",
    (await p.getByRole("navigation", { name: "Queue pages" }).count()) === 0,
  );
  await link(p, "Open the last matching page").focus();
  await view(p, "stale-page");
  await link(p, "Open the last matching page").click();
  await p.locator('[data-entry="' + approved.id + '"]').waitFor();
  rec(
    "Returning to the last page keeps the reviewed filter",
    new URL(p.url()).searchParams.get("status") === "reviewed" && (await docs.count()) === 1,
  );
  await docs.first().focus();
  await view(p, "recovered-page");
  const observer = await open(team.viewer, 390, 790);
  await observer.goto(queue);
  const theirs = observer.locator('[data-entry="' + approved.id + '"]');
  await theirs.waitFor();
  rec("Viewer starts with one use", (await observer.locator("[data-entry]").count()) === 1);
  const idle = await open(team.viewer, 390, 790);
  await idle.goto(queue);
  const waiting = idle.locator('[data-entry="' + approved.id + '"]');
  await waiting.waitFor();
  const usePath = "usages/" + approved.id;
  if (!(await idle.evaluate(() => navigator.onLine))) {
    throw Error("Chromium needs a network interface to test disconnect and reconnect. A private bridge works.");
  }
  await idle.context().setOffline(true);
  const failed = await req(idle, usePath).then(
    () => false,
    () => true,
  );
  rec("An offline viewer cannot retrieve the use", failed && !(await idle.evaluate(() => navigator.onLine)));
  // This third tab gets no clicks, connectivity events, navigation or user refresh.
  const quiet = await open(team.viewer, 390, 790);
  await quiet.goto(queue);
  const untended = quiet.locator('[data-entry="' + approved.id + '"]');
  await untended.waitFor();
  const since = performance.now();
  const passiveRead = quiet
    .waitForResponse((r) => r.request().method() === "GET" && new URL(r.url()).pathname.endsWith("/usages"), {
      timeout: 65_000,
    })
    .then(
      (response) => ({ response, ms: Math.round(performance.now() - since) }),
      () => null,
    );
  await observer.setViewportSize({ width: 320, height: 770 });
  await theirs.focus();
  await observer.keyboard.press("Enter");
  await button(observer, "History").waitFor();
  const history = await req(p, usePath + "/history");
  const read = history.data.grants.find((g) => g.user_id === team.viewer.id && g.action === "read");
  const revocation = await req(p, usePath + "/grants/" + read.id + "/revoke", "POST", {
    command_id: crypto.randomUUID(),
    expected_version: 1,
    reason: "Site review has ended",
  });
  rec("Owner revokes the viewer's only grant", revocation.status === 200);
  rec("Server immediately denies the old record", (await req(observer, usePath)).status === 404);
  await returnByKeyboard(observer, "320px revoked use", "queue-revoked", "Browse cost records");
  await txt(observer, "Decision queue").waitFor();
  await observer.locator(".desk-wait").first().waitFor({ state: "hidden" });
  rec("An inaccessible record cannot reappear on return to the queue", !(await theirs.isVisible()));
  await txt(observer, "No decisions waiting").waitFor();
  const recovery = idle
    .waitForResponse((r) => r.request().method() === "GET" && new URL(r.url()).pathname.endsWith("/usages"), {
      timeout: 3000,
    })
    .catch(() => null);
  await idle.context().setOffline(false);
  const readBack = await recovery;
  rec(
    "A real reconnect fetches the permitted rows again",
    readBack?.status() === 200 &&
      (await readBack.json()).items.length === 0 &&
      (await idle.evaluate(() => navigator.onLine)),
  );
  await txt(idle, "No decisions waiting")
    .waitFor({ timeout: 3000 })
    .catch(() => {});
  await view(idle, "queue-reconnected");
  rec(
    "Reconnecting a second open queue drops the withdrawn use",
    !(await waiting.isVisible()) && (await txt(idle, "No decisions waiting").isVisible()),
  );

  const grant = await req(p, usePath + "/grants", "POST", {
    command_id: crypto.randomUUID(),
    expected_version: 1,
    user_id: team.viewer.id,
    action: "read",
    reason: "Time-limited inspection",
    expires_at: new Date(Date.now() + 4500).toISOString(),
  });
  rec("One short inspection window is granted", grant.status === 201);
  await Promise.all([observer, idle].map((page) => button(page, "Refresh").click()));
  await Promise.all([theirs.waitFor(), waiting.waitFor()]);
  rec(
    "Renewed access clears the old notice without restoring a revoked selection",
    !(await observer.getByRole("status").filter({ hasText: change }).count()) &&
      (await theirs.evaluate((row) => document.activeElement !== row)),
  );
  await theirs.click();
  await button(observer, "History").waitFor();
  await Promise.all([
    txt(idle, "No decisions waiting")
      .waitFor({ timeout: 8000 })
      .catch(() => {}),
    button(observer, "History")
      .waitFor({ state: "hidden", timeout: 8000 })
      .catch(() => {}),
  ]);
  await view(idle, "expired-queue");
  await view(observer, "expired-detail");
  rec(
    "An open queue retires a timed grant without navigation",
    !(await waiting.isVisible()) && (await txt(idle, "No decisions waiting").isVisible()),
  );
  rec(
    "An open detail closes when its read grant expires",
    !(await button(observer, "History").isVisible()) && (await req(observer, usePath)).status === 404,
  );
  await Promise.all([idle.context().close(), observer.context().close()]);
  const passive = await passiveRead;
  if (!passive) throw Error("No automatic queue read within one refresh interval and network allowance.");
  await txt(quiet, "No decisions waiting").waitFor({ timeout: 3000 });
  await view(quiet, "quiet-queue");
  fs.writeFileSync(
    dir + "/quiet.json",
    JSON.stringify({ response_ms: passive.ms, status: passive.response.status() }),
  );
  rec(
    "An untouched visible queue loses access even without a reconnect event",
    passive.response.ok() &&
      (await passive.response.json()).items.length === 0 &&
      !(await untended.isVisible()) &&
      (await quiet.evaluate(() => document.visibilityState === "visible")),
  );
  await quiet.context().close();
}

await checkWorkspace(queueJourney, { desktopZoom: true });
