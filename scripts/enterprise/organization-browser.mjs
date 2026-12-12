// Exercise the same administrator in two tabs and two organizations with separate histories.
import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(
  async ({ p, team, button, by, rec, view, req, clickFor, txt }) => {
    const url = "/app/decisions/imports";
    p.setDefaultTimeout(10000);
    await p.goto(url);
    await button(p, "New import").click();
    const example = await clickFor(p, "Load example", "/samples/sap", 200, "GET");
    await p.getByText("This example uses fictional records", { exact: false }).waitFor();
    const second = await p.context().newPage();
    second.setDefaultTimeout(10000);
    await second.goto(url);
    await txt(second, "No imports yet").waitFor();
    const orgs = (await req(p, "orgs")).data;
    const home = orgs.active_org_id;
    const other = orgs.organizations.find((org) => org.name === "Other workshop").org_id;
    const switchTo = async (target) => {
      const choose = by(second, "Active organization");
      if (!(await choose.isVisible())) await second.getByRole("button", { name: /^Account:/ }).click();
      const [response] = await Promise.all([
        second.waitForResponse((r) => new URL(r.url()).pathname.endsWith("/orgs/switch")),
        choose.selectOption(target),
      ]);
      rec("Switch succeeds for a dual administrator", response.status() === 200);
      await second.waitForFunction(
        (id) => document.querySelector('select[aria-label="Active organization"]')?.value === id,
        target,
      );
      await second.keyboard.press("Escape");
      rec("Current organization persisted", (await req(second, "orgs")).data.active_org_id === target);
    };
    await switchTo(other);
    await view(second, "other-tab");
    const submit = () => button(p, "Preview import").click();
    const [response] = await Promise.all([
      p.waitForResponse((r) => new URL(r.url()).pathname.endsWith("/imports/preview")),
      submit(),
    ]);
    rec("Old tab refused before a write", response.status() === 409);
    rec(
      "Original org travels with the form",
      new URL(response.url()).searchParams.get("expected_organization") === home,
    );
    await p.getByText(/The active organization changed/).waitFor();
    const draft = p.getByRole("textbox", { name: "File contents" });
    rec("Old draft remains editable", (await draft.isEditable()) && (await draft.inputValue()) === example.content);
    rec("Other history remains empty", (await req(second, "imports")).data.imports.length === 0);
    await view(p, "wrong-org-blocked", true);
    await switchTo(home);
    rec("No hidden write in original workspace", (await req(second, "imports")).data.imports.length === 0);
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
      await second.reload();
      await txt(second, "No imports yet").waitFor();
      rec("The organization stays the same", (await req(second, "orgs")).data.active_org_id === home);
    };
    await signIn(team.deputy);
    const [wrongActor] = await Promise.all([
      p.waitForResponse((r) => new URL(r.url()).pathname.endsWith("/imports/preview")),
      submit(),
    ]);
    if (wrongActor.status() !== 409) console.log("Same-organization stale write status", wrongActor.status());
    rec("An equally authorized colleague cannot submit the first account's draft", wrongActor.status() === 409);
    rec(
      "The original actor accompanied the write",
      new URL(wrongActor.url()).searchParams.get("expected_actor_id") === String(team.owner.id),
    );
    await p.getByText(/signed-in account changed/i).waitFor();
    rec("Nothing posted as the second administrator", (await req(second, "imports")).data.imports.length === 0);
    await view(p, "wrong-account-blocked", true);
    await signIn(team.owner);
    const result = await clickFor(p, "Preview import", "/imports/preview", 201);
    await txt(p, "Reconciliation").waitFor();
    await view(p, "restored", true);
    rec(
      "Retry writes one staged batch only",
      (await req(second, "imports")).data.imports.length === 1 && !result.active,
    );
    await switchTo(other);
    await button(p, "Refresh snapshot").click();
    await p.getByText(/The active organization changed/).waitFor();
    rec(
      "A stale read cannot render the other organization's snapshot",
      !(await button(p, "Publish snapshot").count()) && !(await txt(p, "Reconciliation").count()),
    );
  },
  { secondOrganization: true },
);
