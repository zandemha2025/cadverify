import assert from "node:assert/strict";

export const PUBLIC_NAV_TARGETS = Object.freeze([
  { label: "Platform", path: "/platform" },
  { label: "Teams", path: "/teams" },
  { label: "Security", path: "/security" },
  { label: "Company", path: "/company" },
].map(Object.freeze));

const entry = {
  signup: { label: "Create account", href: /^\/signup$/ },
  "signed-in": { label: "Open ScaleCAD", href: /^\/(?:app|verify)$/ },
  managed: { label: "Sign in", href: /^\/login$/ },
};

const signals = {
  "/": [/cost/i, /Watch demo/i],
  "/platform": [/Keep the part, the decision and the evidence together/i, /manufacturing/i],
  "/api-reference": [/API reference/i, /\/api\/v1\/validate\/cost/],
  "/teams": [/Start with the work you need to move forward/i, /sourcing/i],
  "/teams/cost-engineering": [/Cost engineering/i, /estimate/i],
  "/teams/design-engineering": [/Design engineering/i, /manufacturing/i],
  "/teams/sourcing": [/Sourcing/i, /quote/i],
  "/teams/in-house-manufacturing": [/manufacturing/i, /equipment/i],
  "/teams/shop-owners": [/Shop owners/i, /incoming job/i],
  "/method": [/Know how the answer was reached/i, /geometry/i],
  "/security": [/security/i, /CAD files/i],
  "/status": [/Service status/i, /Service updates/i],
  "/company": [/pilot/i, /Make the decision easier to explain/i],
  "/pilot": [/Find out which work belongs on your floor/i, /equipment/i],
  "/contact": [/support/i, /security/i],
  "/pilot-report": [/pilot/i, /report/i],
  "/privacy": [/Privacy/i, /collect/i],
  "/terms": [/Terms/i, /verdict/i],
  "/dpa": [/Data processing/i, /Subprocessors/i],
};

export const publicRoutes = Object.freeze([...Object.keys(signals), "/docs"]);

export function assertPublicDocument(route, { path, heading, text, links }, access = "signup") {
  const expected = route === "/docs" ? "/api-reference" : route;
  assert.equal(path, expected, route + " landed on the wrong page");
  assert(heading.trim(), route + " has no visible heading");
  if (route === "/") {
    assert.equal(heading.replace(/\s+/g, " ").trim(), "See what it takes to make your part.", "Wrong homepage heading");
    assert.doesNotMatch(text, /\bsamples?\b/i, "Homepage offers a sample");
    assert(text.includes(entry[access].label), "Homepage missing " + entry[access].label);
    assert.doesNotMatch(text, /check my part|choose a file|drop a CAD file here/i, "Homepage offers a file picker");
  }
  for (const signal of signals[expected]) assert.match(text, signal, route + " missing " + signal);
  for (const link of links) {
    assert.doesNotMatch(link, /^\/(?:developers|pricing|plans|sample|docs)(?:[/?#]|$)/i, route + " links to " + link);
  }
  assert.doesNotMatch(text, /\b(?:sample (?:part|output|geometry|record)|(?:public|recorded) sample|(?:explore|try) a sample|view plans|compare plans)\b/i);
}

export function watchPublicFiles(page) {
  const attempts = [];
  const opened = () => attempts.push("file chooser");
  const request = req => {
    const path = new URL(req.url()).pathname;
    if (path === "/onboarding" && req.isNavigationRequest()) attempts.push("onboarding");
    if (["GET", "HEAD", "OPTIONS"].includes(req.method())) return;
    if (/^\/api\/(?:proxy\/)?(?:validate|checks|uploads|direct-uploads|batch)(?:\/|$)/.test(path) ||
      /^(?:multipart\/form-data|application\/(?:octet-stream|step)|model\/)/i.test(req.headers()["content-type"] || "")) {
      attempts.push("CAD request");
    }
  };
  page.on("filechooser", opened);
  page.on("request", request);
  return () => {
    page.off("filechooser", opened);
    page.off("request", request);
    assert.deepEqual(attempts, [], "Unexpected file activity or onboarding redirect before workspace entry");
  };
}

export async function checkNoFileControls(page) {
  assert.equal(await page.locator('input[type="file"]').count(), 0, "Unexpected file input, including hidden inputs");
  assert.equal(await page.getByRole("button", { name: /^(?:Check my part|Choose a file|Remove file|Use a different file)$/i }).count(), 0);
}

export async function checkPasswordSignup(page) {
  await page.getByLabel("Email", { exact: true }).waitFor();
  await page.getByLabel("Password", { exact: true }).waitFor();
  await checkNoFileControls(page);
  const fields = await page.locator("form input:not([type=hidden]), form select, form textarea")
    .evaluateAll(inputs => inputs.map(input => input.type));
  assert.deepEqual(fields, ["email", "password"], "Signup must only ask for email and password");
}

export async function checkPublicPage(page, route, access = "signup") {
  const title = page.getByRole("heading", { level: 1 }).first();
  await title.waitFor({ state: "visible" });
  const heading = (await title.innerText()).trim();
  const content = await page.evaluate(() => ({
    path: location.pathname,
    text: document.querySelector("main")?.innerText.replace(/\s+/g, " ").trim() || "",
    links: [...document.links].filter((a) => a.origin === location.origin).map((a) => a.pathname),
  }));
  assertPublicDocument(route, { heading, ...content }, access);
  await checkNoFileControls(page);
  if (route === "/") {
    const main = page.getByRole("main");
    const action = main.getByRole("link", { name: entry[access].label, exact: true }).first();
    await action.waitFor({ state: "visible" });
    assert.match(await action.getAttribute("href"), entry[access].href, "Wrong workspace entry destination");
    const demo = main.getByRole("link", { name: "Watch demo", exact: true });
    await demo.waitFor({ state: "visible" });
    assert.equal(await demo.getAttribute("href"), "#how-it-works");
    assert.equal(await main.locator("#how-it-works").count(), 1);
  }
  return heading;
}

export async function checkPublicNavigation(page) {
  const nav = page.getByRole("navigation", { name: "Primary", exact: true });
  await nav.waitFor({ state: "visible" });
  const links = await nav.getByRole("link").evaluateAll((anchors) =>
    anchors.map((a) => ({ label: a.innerText.trim(), path: a.getAttribute("href") })),
  );
  assert.deepEqual(
    links.filter(({ label }) => !["Sign in", "Get started"].includes(label)),
    PUBLIC_NAV_TARGETS,
    "Unexpected public navigation or destination",
  );
  const header = page.getByRole("banner");
  for (const [name, href] of [["Sign in", "/login"], ["Get started", "/signup"]]) {
    const link = header.getByRole("link", { name, exact: true });
    await link.waitFor({ state: "visible" });
    assert.equal(await link.getAttribute("href"), href, name + " is misdirected");
  }
  return nav;
}
