import { randomUUID } from "node:crypto";
import { checkWorkspace } from "./workspace-browser.mjs";

const expiry = (page) => page.getByRole("combobox", { name: "Expires", exact: true });
const access = (page) => page.getByRole("combobox", { name: "Access", exact: true });
const limits = (page) => expiry(page).locator("option").allTextContents();
const lifetime = (row, days) =>
  Math.abs(Date.parse(row.expires_at) - Date.parse(row.created_at) - days * 86400000) < 5000;
const displayDate = (row) =>
  new Date(row.expires_at).toLocaleDateString("en-US", {
    timeZone: "UTC",
    year: "numeric",
    month: "short",
    day: "numeric",
  });

await checkWorkspace(
  async ({ p, team, open, req, rec, button, view }) => {
    const name = "Sync – 東京";
    const field = p.locator("#a-key-name");
    const keys = async () => (await req(p, "keys/org")).data.keys;
    const apply = async (days, version) => {
      const response = await req(p, "tenant-controls/profile", "PUT", {
        command_id: randomUUID(),
        expected_version: version,
        profile: { legal_owner_id: team.owner.id, mode: "standard", max_key_days: days },
      });
      rec("Owner sets limit of " + days + (days === 1 ? " day" : " days"), response.status === 200);
    };
    const fits = async (page) =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth + 1 &&
          [...document.querySelectorAll(".a-frow :is(input,select,button),#a-exp-h,.a-url small")].every(
            (el) => {
              const rect = el.getBoundingClientRect();
              return rect.left >= -1 && rect.right <= innerWidth + 1;
            },
          ),
      );
    // A failing screenshot must never include the one-time value.
    await p.addInitScript(() =>
      document.addEventListener("DOMContentLoaded", () => {
        const style = document.createElement("style");
        style.textContent = ".a-dlg > code, [data-l=Key] { visibility: hidden !important }";
        document.head.appendChild(style);
      }),
    );
    const finish = async () => {
      const dialog = p.getByRole("dialog", { name: "Save your API key" });
      await dialog.waitFor();
      const facts = await dialog.locator("#a-rv-d").innerText();
      await dialog.getByRole("checkbox").check();
      await button(dialog, "Done").click();
      await dialog.waitFor({ state: "hidden" });
      return facts;
    };

    await p.goto("/app/account/api");
    await p.getByText("No API keys", { exact: true }).waitFor();
    rec(
      "Empty account keeps standard lifetimes",
      (await limits(p)).join() === "In 30 days,In 90 days,In 365 days,Never",
    );
    await apply(7, 0);
    await p.goto("/app/account/sso");
    const guidance = p.locator(".a-url").filter({ hasText: "SCIM base URL" });
    const guide = guidance.getByRole("link", { name: "API and keys" });
    await guide.focus();
    rec(
      "Directory guidance names access and expiry",
      (await guidance.innerText()).includes("Read and write and set an expiry date"),
    );
    await view(p, "sync-setup");
    await guide.press("Enter");
    await p.getByText(/Organization limit of 7 days/).waitFor();
    rec("Keyboard opens the key form", new URL(p.url()).pathname === "/app/account/api");
    rec(
      "Seven days is the only available lifetime",
      (await limits(p)).join() === "In 7 days" && (await expiry(p).inputValue()) === "7",
    );
    await access(p).selectOption("read_write");
    await field.fill(name);
    rec("Wide controls fit", await fits(p));
    await view(p, "seven-days");
    await button(p, "Create key").click();
    const first = await finish();
    const [initial] = await keys();
    rec("First key lasts seven days", initial.name === name && lifetime(initial, 7));
    rec(
      "First key belongs to the administrator",
      initial.yours &&
        initial.owner_user_id === team.owner.id &&
        initial.effective_scope === "read_write" &&
        !("secret" in initial),
    );
    rec(
      "First dialog reports stored expiry",
      first.includes("Read and write, expires " + displayDate(initial)),
    );

    await apply(1, 1);
    await p.setViewportSize({ width: 320, height: 860 });
    const long = "Révision 設計 مرحبا ".repeat(5).slice(0, 80);
    await field.fill(long);
    const stale = p.getByText("That lifetime is unavailable. Check the expiry and try again.", {
      exact: true,
    });
    await button(p, "Create key").click();
    await stale.waitFor();
    rec("Stale lifetime refused", await stale.isVisible());
    await p.getByText(/Organization limit of 1 day\./).waitFor();
    rec("Stale request created nothing", (await keys()).length === 1);
    rec(
      "Refresh preserves name and selects one day",
      (await field.inputValue()) === long &&
        (await limits(p)).join() === "In 1 day" &&
        (await expiry(p).inputValue()) === "1",
    );
    rec("Narrow controls fit", await fits(p));
    await stale.scrollIntoViewIfNeeded();
    await view(p, "stale-320");
    await button(p, "Create key").click();
    const second = await finish();
    const next = (await keys()).find((k) => k.name === long);
    rec(
      "Long multilingual name retained for one day",
      next && lifetime(next, 1) && second.includes(displayDate(next)),
    );
    await button(p, "Rotate " + name).click();
    await button(p, "Rotate key").click();
    const replacement = await finish();
    const rotated = await keys();
    const active = rotated.find((k) => k.name === name && !k.revoked_at);
    rec(
      "Rotation retires the original",
      rotated.length === 3 && !!rotated.find((k) => k.id === initial.id)?.revoked_at,
    );
    rec(
      "Replacement respects the shorter limit",
      active && lifetime(active, 1) && replacement.includes(displayDate(active)),
    );
    rec(
      "Other key remains active",
      rotated.some((k) => k.id === next.id && !k.revoked_at),
    );
    const row = p.locator("[data-key-row='" + active.id + "']");
    await row.evaluate((el) => el.scrollIntoView({ block: "start" }));
    rec(
      "Active row shows the new expiry",
      (await row.locator('[data-l="Expires"]').innerText()).includes(displayDate(active)),
    );
    await view(p, "renewed-320");

    const viewer = await open(team.viewer, 320, 860);
    await viewer.goto("/app/account/api");
    await viewer.getByText("No API keys", { exact: true }).waitFor();
    rec("Viewer sees only their own keys", !(await viewer.getByText(name, { exact: true }).count()));
    rec(
      "Viewer sees one day and read only",
      (await expiry(viewer).inputValue()) === "1" &&
        (await access(viewer).inputValue()) === "read" &&
        (await access(viewer)
          .locator('option[value="read_write"]')
          .evaluate((option) => option.disabled && option.matches(":disabled"))),
    );
    await access(viewer).focus();
    await access(viewer).press("ArrowDown");
    rec("Viewer keyboard selection stays read only", (await access(viewer).inputValue()) === "read");
    await view(viewer, "viewer-320");
    await viewer.goto("/app/account/sso");
    const narrow = viewer.locator(".a-url").filter({ hasText: "SCIM base URL" });
    await narrow.scrollIntoViewIfNeeded();
    rec("Narrow setup fits", await fits(viewer));
    await view(viewer, "sync-320");
    await apply(45, 2);
    await p.route("**/api/proxy/keys/policy", (route) => route.abort("failed"), { times: 1 });
    await p.reload();
    await button(p, "Retry").waitFor();
    rec(
      "Creation waits for a policy",
      (await button(p, "Create key").isDisabled()) && (await expiry(p).isDisabled()),
    );
    await p.locator("[data-key-row]").first().waitFor();
    rec("Readback survives a policy outage", (await p.locator("[data-key-row]").count()) === 3);
    await button(p, "Retry").click();
    await p.getByText(/Organization limit of 45 days/).waitFor();
    rec("Retry restores shorter and exact lifetimes", (await limits(p)).join() === "In 30 days,In 45 days");
    await expiry(p).selectOption("45");
    await button(p, "Create key").click();
    const blank = await finish();
    const final = (await keys()).find((k) => k.name === "Default");
    rec(
      "Blank name creates a bounded default key",
      final && lifetime(final, 45) && blank.includes(displayDate(final)),
    );
  },
  { practice: true },
);
