import assert from "node:assert/strict";

export const PUBLIC_NAV_TARGETS = Object.freeze([
  { label: "Platform", path: "/platform" },
  { label: "Teams", path: "/teams" },
  { label: "Security", path: "/security" },
  { label: "Company", path: "/company" },
].map(Object.freeze));

const signals = {
  "/": [/cost/i, /Check my part/i],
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

export function assertPublicDocument(route, { path, heading, text, links }) {
  const expected = route === "/docs" ? "/api-reference" : route;
  assert.equal(path, expected, route + " landed on the wrong page");
  assert(heading.trim(), route + " has no visible heading");
  if (route === "/") {
    assert.equal(heading.replace(/\s+/g, " ").trim(), "Check your part before you make it.", "Wrong homepage heading");
    assert.doesNotMatch(text, /\bsamples?\b/i, "Homepage offers a sample");
  }
  for (const signal of signals[expected]) assert.match(text, signal, route + " missing " + signal);
  for (const link of links) {
    assert.doesNotMatch(link, /^\/(?:developers|pricing|plans|sample|docs)(?:[/?#]|$)/i, route + " links to " + link);
  }
  assert.doesNotMatch(text, /\b(?:sample (?:part|output|geometry|record)|(?:public|recorded) sample|(?:explore|try) a sample|view plans|compare plans)\b/i);
}

export async function checkPublicPage(page, route) {
  const title = page.getByRole("heading", { level: 1 }).first();
  await title.waitFor({ state: "visible" });
  const heading = (await title.innerText()).trim();
  const content = await page.evaluate(() => ({
    path: location.pathname,
    text: document.querySelector("main")?.innerText.replace(/\s+/g, " ").trim() || "",
    links: [...document.links].filter((a) => a.origin === location.origin).map((a) => a.pathname),
  }));
  assertPublicDocument(route, { heading, ...content });
  if (route === "/") {
    await page.getByRole("main").getByRole("button", { name: "Check my part", exact: true }).first()
      .waitFor({ state: "visible" });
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
