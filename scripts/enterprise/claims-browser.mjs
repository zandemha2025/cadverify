// Check pilot evidence and account disclosures in the disposable lab. Never send a pilot request.
import { checkPublicPage } from "../e2e/public-site-journey.mjs";
import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(async ({ p, rec, team, open, view, link, button, req, zoom, api }) => {
  const real = await fetch(api + "/api/v1/deployment").then((r) => r.json());
  const region = real.declared.data_region;
  rec("Lab declares only a region and local storage", region === "fixture-east" && real.file_storage.kind === "local" && real.direct_upload_storage?.kind === "local"
    && real.declared.hosting === null && real.declared.backup_retention_days === null);
  const press = async (page, target) => {
    await target.focus();
    await page.keyboard.press("Enter");
  };
  const center = (locator) => locator.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  let submissions = 0;
  const localOnly = async (page) => {
    page.setDefaultTimeout(8000);
    await page.context().route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/pilot/request" && route.request().method() === "POST") {
        submissions++;
        return route.abort();
      }
      return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ? route.continue() : route.abort();
    });
  };
  const reviewPage = async (page, route) => {
    await checkPublicPage(page, route, "signed-in");
    rec(route + " contains no public plans or retired walkthroughs",
      !/\b(?:compare plans|view plans|pricing|developers|samples?)\b|\$7,500|\$149\b/i.test(await page.locator("main").innerText()));
  };
  const fit = async (page, selector, label) => {
    const result = await page.locator(selector).first().evaluate((section) => {
      const clipped = [...section.querySelectorAll("h1,h2,h3,p,li,dt,dd,th,td,a,button,summary")]
        .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.tagName + "." + el.className);
      return { clipped, overflow: document.documentElement.scrollWidth - innerWidth };
    });
    if (result.overflow > 0 || result.clipped.length) {
      console.log(label, result);
      await view(page, "clipped");
    }
    rec(label + " fits the viewport", result.overflow <= 0 && !result.clipped.length);
  };
  const disclosure = async (page, route) => {
    const text = await page.locator("#hosting").innerText();
    rec(route + " separates provider, region, storage and backups",
      /Saved files\W+On the server’s own disk/.test(text) && /Temporary uploads\W+On the server’s own disk/.test(text)
      && /Hosting provider\W+Not stated/.test(text)
      && text.includes(region) && /Backups\W+Not stated/.test(text));
    const body = await page.locator("main").first().innerText();
    rec(route + " discloses holds and conditional processors", body.includes("active hold")
      && body.includes("When enabled for your account") && !/Only your team|Nothing expires|Nothing else receives/.test(body));
  };

  await localOnly(p);
  for (const route of ["/security", "/dpa", "/privacy"]) {
    await p.goto(route);
    await reviewPage(p, route);
    await disclosure(p, route);
    await center(p.locator("#hosting"));
    await view(p, route.slice(1) + "-hosting");
    const { after } = await zoom(2);
    rec(route + " native desktop zoom", after.width <= 640);
    await fit(p, "main article", route + " at 200%");
    await zoom(1);
  }
  await p.goto("/app/check");
  const notice = p.locator(".ftrust").first();
  await notice.waitFor();
  rec("Original CAD sharing is visible before file selection", /approval.*links and packages.*original CAD/.test(await notice.innerText()));
  await view(p, "before-upload");
  await press(p, notice.getByRole("link", { name: "Your files and data" }));
  await p.locator("#hosting").getByText(/fixture-east/).waitFor();
  await disclosure(p, "/app/account/data");
  const controls = link(p, "Review organization controls");
  await controls.waitFor();
  await center(p.locator("#review"));
  await view(p, "admin-review");
  const summary = p.getByRole("complementary", { name: "In short" });
  await link(summary, "Sign-in and access").focus();
  await p.keyboard.press("Tab");
  const deletion = link(summary, "Keeping and deleting");
  const reachable = await deletion.evaluate((a) => {
    const { top, bottom } = a.getBoundingClientRect();
    return document.activeElement === a && top >= 0 && bottom <= innerHeight && a.closest("aside").getBoundingClientRect().top >= 0;
  });
  await view(p, "keyboard-retention");
  rec("Keyboard users reach the last data summary entry without losing the header", reachable);
  await press(p, controls);
  await p.getByRole("heading", { name: "Organization controls" }).waitFor();
  rec("Administrator reaches the real controls through the upload notice", new URL(p.url()).pathname === "/app/decisions/controls");
  await p.goto("/app/shop/actuals");
  const evidence = p.locator("#accuracy").getByRole("link", { name: "Which costs count as evidence?" });
  await evidence.waitFor();
  const current = await req(p, "actuals/accuracy");
  const pilot = await req(p, "actuals/calibration");
  rec("The empty pilot has access but no qualifying jobs", pilot.status === 200 && pilot.data.can_apply && !pilot.data.proposal.enough);
  rec("No jobs means no measured supplier accuracy", current.status === 200 && current.data.summary.parts === 0
    && current.data.summary.supplier_validation === false);
  await center(p.locator("#accuracy"));
  await view(p, "actuals-empty");
  await press(p, evidence);
  const criteria = p.locator("#evidence");
  await criteria.waitFor();
  await reviewPage(p, "/method");
  const scope = await criteria.innerText();
  rec("Calibration distinguishes supplier, synthetic and unsupported costs",
    ["synthetic", "USD", "anonymous replies", "unconverted currencies", "weldment", "Hours alone", "8 eligible jobs", "3 held-out results"].every((x) => scope.includes(x)));
  rec("Missing supplier prices stay unknown and yield no savings claim",
    /supplier prices.*unknown.*no cost comparison or savings/i.test(await p.locator("#sources").innerText()));
  rec("Held-out parts stay outside fitting and the minimum cannot guarantee accuracy",
    /stay out of the fit/i.test(scope) && /does not guarantee accuracy/i.test(scope));
  await center(criteria);
  await view(p, "evidence");
  await press(p, link(p, "Review the pilot evidence"));
  await p.locator("#accuracy").getByText(/accuracy as unknown/).waitFor();
  await reviewPage(p, "/pilot-report");
  const accuracy = await p.locator("#accuracy").innerText();
  rec("The pilot report keeps missing evidence visible", new URL(p.url()).hash === "#accuracy"
    && /set aside before fitting.*each method.*misses.*assumed/i.test(accuracy));
  const discuss = p.locator("#next a[href='/pilot#pilot']");
  rec("The report links directly to the pilot form", await discuss.isVisible());
  await center(discuss);
  await view(p, "pilot-entry");
  await press(p, discuss);
  const form = p.getByRole("form", { name: "Plan a pilot" });
  await form.waitFor();
  await reviewPage(p, "/pilot");
  const inputs = await p.locator("#inputs").innerText();
  rec("Pilot intake separates approved files from missing buy prices", /before sharing CAD/i.test(inputs)
    && /25.*STL.*STEP.*IGES/i.test(inputs) && /missing.*unknown/i.test(inputs));
  const limits = await p.locator("#scope").innerText();
  rec("Pilot scope identifies the site, part count and duration", /one plant/i.test(limits)
    && /500 supported part numbers/.test(limits) && /4–6 weeks/.test(limits));
  rec("Equipment decisions require engineering review", /engineer.*(?:review|confirm).*change/i.test(await p.locator("#outcome").innerText()));
  const question = form.getByRole("textbox", { name: "Your question" });
  rec("Pilot intake says to omit files and confidential prices", await question.getAttribute("aria-describedby") === "pilot-data-notice"
    && /Leave out restricted CAD.*supplier prices/.test(await form.innerText()) && !(await form.locator('input[type=file]').count()));
  await question.fill("試験 工程 • مراحل الإنتاج • " + "Lieferantenpreiskalkulation".repeat(80));
  rec("Intake enforces its length limit before submission", (await question.inputValue()).length === 1900);
  await center(form);
  await view(p, "intake");
  await press(p, form.getByRole("link", { name: "Review data handling" }));
  await p.locator("#review").getByText(/until your organization approves/).waitFor();
  rec("Pilot intake leads to data approval without submitting", new URL(p.url()).pathname === "/security"
    && new URL(p.url()).hash === "#review" && submissions === 0);

  await p.goto("/");
  await reviewPage(p, "/");
  const header = p.getByRole("banner");
  rec("Members can reopen the workspace without another signup",
    await link(header, "Open ScaleCAD").getAttribute("href") === "/app"
      && await link(header, "Get started").count() === 0 && await link(header, "Sign in").count() === 0);
  const handling = p.getByRole("region", { name: "Before you share a design." });
  const terms = (await handling.innerText()).replace(/\s+/g, " ");
  rec("Member sees workspace storage and deletion limits before opening the app",
    terms.includes("Everyone in your workspace can see standard saved parts and costs. Controlled parts may need extra permission.")
    && terms.includes("Anyone with a public link can open what it shares. Server operators can access storage.")
    && terms.includes("processes files on its servers and saves parts and results in your workspace.")
    && terms.includes("Holds and retention rules can block deletion.")
    && (await link(handling, "File handling and security").getAttribute("href")) === "/security"
    && await p.locator('input[type="file"]').count() === 0);

  for (const [route, selector] of [
    ["/", "#main"], ["/pilot", "article"], ["/method", "article"], ["/pilot-report", "article"],
    ["/app/account/data", ".t-page"], ["/app/shop/actuals", "#accuracy"],
  ]) {
    await p.goto(route);
    if (route === "/app/shop/actuals") await p.locator("#accuracy").getByText(/Keep test jobs/).waitFor();
    if (route === "/app/account/data") await p.locator("#hosting").getByText(/fixture-east/).waitFor();
    await zoom(2);
    await fit(p, selector, route + " at 200%");
    await zoom(1);
  }

  const reader = await open(team.viewer);
  await localOnly(reader);
  for (const [route, selector] of [
    ["/", "#main"], ["/pilot", "article"], ["/method", "article"], ["/pilot-report", "article"],
    ["/privacy", "article"], ["/dpa", "article"], ["/security", "article"], ["/app/shop/actuals", "#accuracy"], ["/app/account/data", ".t-page"],
  ]) {
    await reader.goto(route);
    if (route === "/app/account/data") {
      await reader.locator("#hosting").getByText(/fixture-east/).waitFor();
      rec("A viewer receives the administrator handoff", !(await link(reader, "Review organization controls").count())
        && await reader.getByText("Ask an administrator to review organization controls.").isVisible());
    }
    if (route === "/app/shop/actuals") await reader.locator("#accuracy").getByText(/Keep test jobs/).waitFor();
    for (const width of [320, 390, 768, 1280, 1440]) {
      await reader.setViewportSize({ width, height: 800 });
      await fit(reader, selector, route + " at " + width);
      if (width === 320 && route === "/") {
        const security = link(reader.getByRole("main"), "File handling and security");
        await security.focus();
        await reader.keyboard.press("Shift+Tab");
        await reader.keyboard.press("Tab");
        rec("The narrow file disclosure reaches Security by keyboard", await security.evaluate((a) =>
          document.activeElement === a && a.getAttribute("href") === "/security"));
        await fit(reader, selector, "File disclosure at 320");
      }
      if (width === 390) {
        const target = {
          "/app/account/data": "#review", "/app/shop/actuals": "#accuracy", "/": "#before",
          "/pilot": "#pilot", "/method": "#evidence", "/pilot-report": "#accuracy", "/security": "#review",
        }[route] ?? "#hosting";
        await center(reader.locator(target).first());
        await view(reader, (route.split("/").pop() || "home") + "-390");
      }
    }
  }

  // Simulate an unavailable service and a separate operator declaration at the HTTP boundary.
  const settings = "**/api/proxy/deployment";
  const hosting = reader.locator("#hosting");
  await reader.route(settings, (r) => r.fulfill({ status: 503, json: {} }), { times: 1 });
  await reader.reload();
  await button(reader, "Try again").waitFor();
  const fields = ["Saved files", "Temporary uploads", "Hosting provider", "Data region", "Encryption at rest", "Backups"];
  const entries = await hosting.locator("dt").allTextContents();
  rec("Unavailable deployment never displays stale provider claims", !(await hosting.innerText()).includes(region)
    && entries.length === fields.length && fields.every(key => entries.includes(key))
    && (await hosting.locator("dd").filter({ hasText: /^Not stated for this deployment\.$/ }).count()) === fields.length);
  await center(hosting);
  await view(reader, "no-deployment");
  await press(reader, button(reader, "Try again"));
  await hosting.getByText(/fixture-east/).waitFor();
  await disclosure(reader, "Retry");
  await center(hosting);
  await view(reader, "recovered");
  const long = "مستودع 試験 " + "Auftragsdatenverarbeitungszuständigkeit".repeat(4);
  await reader.route(settings, (r) => r.fulfill({ json: {
    file_storage: { kind: "s3", region: null, s3_compatible: true, encryption: "sse-kms" },
    declared: { hosting: long, data_region: null, encryption_at_rest: null, backup_retention_days: 1 },
  } }));
  await reader.reload();
  await hosting.getByText(long).waitFor();
  const profile = await hosting.innerText();
  rec("A custom store remains distinct from a region or cloud assurance", /S3-compatible.*region not stated/.test(profile)
    && profile.includes("1 day.") && !/Amazon|AWS|Every stored/.test(profile));
  await fit(reader, ".t-page", "Multilingual desktop hosting");
  await reader.locator("html").evaluate((el) => { el.dir = "rtl"; });
  await reader.setViewportSize({ width: 320, height: 820 });
  await center(hosting);
  await fit(reader, ".t-page", "RTL multilingual hosting at 320");
  await view(reader, "rtl-320");
  await reader.close();
}, { desktopZoom: true });
