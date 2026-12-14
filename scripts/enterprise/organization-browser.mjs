// Exercise the same administrator in two tabs and two organizations with separate histories.
import { checkWorkspace } from "./workspace-browser.mjs";
import { attachExport, uploadPracticeExport } from "./imports-fixture-browser.mjs";

await checkWorkspace(
  async ({ p, team, button, by, rec, view, req, clickFor, txt }) => {
    const url = "/app/decisions/imports";
    p.setDefaultTimeout(10000);
    await p.goto(url);
    await button(p, "New import").click();
    const example = await uploadPracticeExport({ p, req, rec }, "sap");
    const second = await p.context().newPage();
    second.setDefaultTimeout(10000);
    const orgs = (await req(p, "orgs")).data;
    const home = orgs.active_org_id;
    const other = orgs.organizations.find((org) => org.name === "Other workshop").org_id;
    const origin = new URL(p.url()).origin;
    const matches = (r, method, path) =>
      r.request().method() === method && new URL(r.url()).origin === origin &&
      new URL(r.url()).pathname === "/api/proxy/" + path;
    const scoped = (r, actor, org) => {
      const params = new URL(r.url()).searchParams;
      return params.getAll("expected_actor_id").length === 1 && params.get("expected_actor_id") === String(actor.id) &&
        params.getAll("expected_organization").length === 1 && params.get("expected_organization") === org;
    };
    const openHistory = async (page, actor, org) => {
      const [read, document] = await Promise.all([
        page.waitForResponse((r) => matches(r, "GET", "imports")),
        page.goto(url),
      ]);
      await txt(page, "No imports yet").waitFor();
      rec("A fresh imports document reads the intended empty history",
        document?.ok() && read.status() === 200 && scoped(read, actor, org) &&
        (await read.json()).imports.length === 0);
    };
    await openHistory(second, team.owner, home);
    const account = second.getByRole("button", { name: /^Account:/ });
    const choose = by(second, "Active organization");
    const isHome = (u) => u.origin === origin && u.pathname === "/app";
    const switchTo = async (target) => {
      await account.click();
      await choose.waitFor();
      rec("Switch starts in the other workspace", (await choose.inputValue()) === (target === home ? other : home));
      // The switch discards the old document and its open menu. A select
      // changing in place is not evidence that the next document is bound.
      const [response, document] = await Promise.all([
        second.waitForResponse((r) => matches(r, "POST", "orgs/switch")),
        second.waitForResponse((r) => r.request().isNavigationRequest() &&
          r.frame() === second.mainFrame() && isHome(new URL(r.url()))),
        choose.selectOption(target),
      ]);
      rec("Switch succeeds for a dual administrator",
        response.status() === 200 && response.request().postDataJSON().org_id === target);
      await second.waitForURL(isHome, { waitUntil: "domcontentloaded" });
      // Home can paint its header before the client has loaded memberships.
      const workspace = orgs.organizations.find((org) => org.org_id === target);
      await account.and(second.getByRole("button", { name: workspace.name })).waitFor();
      rec("Switch replaces the imports document with Home", document.ok() && !(await choose.count()));
      await account.click();
      await choose.waitFor();
      rec("Reopened menu shows the selected organization", (await choose.inputValue()) === target);
      await second.keyboard.press("Escape");
      const current = await req(second, "orgs");
      rec("Current organization persisted", current.status === 200 && current.data.active_org_id === target &&
        current.data.organizations.some((o) => o.org_id === target && o.is_active && o.org_role === "admin"));
      await openHistory(second, team.owner, target);
    };
    const draft = p.getByRole("textbox", { name: "File contents" });
    const sameDraft = async () => (await draft.isEditable()) && (await draft.inputValue()) === example.content;
    const blocked = async (response, message) => {
      if (response.headers()["x-scalecad-workspace-changed"] === "1") {
        await p.getByRole("heading", { name: "Your workspace changed", exact: true }).waitFor();
        rec("Marked workspace change locks the old tab without exposing a draft",
          (await button(p, "Open Home").isVisible()) && !(await draft.count()) && !(await button(p, "Preview import").count()));
        return true;
      }
      await p.getByText(message).waitFor();
      return false;
    };
    const restoreDraft = async (locked) => {
      if (locked) {
        // A locked tab cannot retain the old editor. Reopen only after the
        // owner has returned and use the same local file in the fresh tab.
        await Promise.all([p.waitForURL(isHome), button(p, "Open Home").click()]);
        await openHistory(p, team.owner, home);
        await button(p, "New import").click();
        await attachExport(p, example);
      }
      rec("Restored owner has the original file contents", await sameDraft());
    };
    const stalePreview = async () => {
      rec("Original draft is editable before submission", await sameDraft());
      const [reply] = await Promise.all([
        p.waitForResponse((r) => matches(r, "POST", "imports/preview")),
        button(p, "Preview import").click(),
      ]);
      rec("Stale preview carries the original file and both identity constraints",
        scoped(reply, team.owner, home) && reply.request().postDataJSON().content === example.content);
      return reply;
    };
    await switchTo(other);
    await view(second, "other-tab");
    const response = await stalePreview();
    rec("Old tab refused before a write", response.status() === 409);
    rec(
      "Original org travels with the form",
      new URL(response.url()).searchParams.get("expected_organization") === home,
    );
    const orgLocked = await blocked(response, /The active organization changed/);
    if (!orgLocked) rec("Old draft remains editable", await sameDraft());
    rec("Other history remains empty", (await req(second, "imports")).data.imports.length === 0);
    await view(p, "wrong-org-blocked", true);
    await switchTo(home);
    rec("No hidden write in original workspace", (await req(second, "imports")).data.imports.length === 0);
    await restoreDraft(orgLocked);
    const signIn = async (user) => {
      const status = await second.evaluate(
        async (fields) => {
          const logout = await fetch("/api/auth/logout", { method: "POST" });
          if (!logout.ok) return logout.status;
          return (
            await fetch("/api/auth/login", {
              method: "POST",
              body: JSON.stringify(fields),
              headers: { "content-type": "application/json" },
            })
          ).status;
        },
        { email: user.email, password: user.password },
      );
      rec("Account changes in the second tab", status === 200);
      await openHistory(second, user, home);
      rec("The organization stays the same", (await req(second, "orgs")).data.active_org_id === home);
    };
    await signIn(team.deputy);
    const wrongActor = await stalePreview();
    if (wrongActor.status() !== 409) console.log("Same-organization stale write status", wrongActor.status());
    rec("An equally authorized colleague cannot submit the first account's draft", wrongActor.status() === 409);
    rec(
      "The original actor accompanied the write",
      new URL(wrongActor.url()).searchParams.get("expected_actor_id") === String(team.owner.id),
    );
    const actorLocked = await blocked(wrongActor, /signed-in account changed/i);
    if (!actorLocked) rec("The account mismatch preserves the original local draft", await sameDraft());
    rec("Nothing posted as the second administrator", (await req(second, "imports")).data.imports.length === 0);
    await view(p, "wrong-account-blocked", true);
    await signIn(team.owner);
    await restoreDraft(actorLocked);
    const result = await clickFor(p, "Preview import", "/imports/preview", 201);
    await txt(p, "Reconciliation").waitFor();
    await view(p, "restored", true);
    const saved = await req(second, "imports");
    rec(
      "Retry writes one staged batch only",
      saved.status === 200 && saved.data.imports.length === 1 && saved.data.imports[0].id === result.id &&
        result.active === false && saved.data.imports[0].active === false,
    );
    await switchTo(other);
    const [stale] = await Promise.all([
      p.waitForResponse((r) => matches(r, "GET", "imports/" + result.id)),
      button(p, "Refresh snapshot").click(),
    ]);
    rec("Snapshot read refused for the original actor and organization",
      stale.status() === 409 && scoped(stale, team.owner, home));
    await blocked(stale, /The active organization changed/);
    rec(
      "A stale read cannot render the other organization's snapshot",
      !(await button(p, "Publish snapshot").count()) && !(await txt(p, "Reconciliation").count()),
    );
  },
  { secondOrganization: true },
);
