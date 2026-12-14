import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import * as binding from "../../lib/workspace-binding.ts";

const modules = createRequire(import.meta.url);
const ts = modules("typescript");
const react = modules("react");
const { renderToStaticMarkup } = modules("react-dom/server");
const cost = "(app)/cost/page", analyze = "(app)/analyze/page", verify = "(verify)/verify/page";
const repair = "(app)/analyses/[id]/layout";
const packages = "(app)/rfq-packages/page", decision = "(app)/cost-decisions/[id]/layout";
const routes = [cost, analyze, verify, repair, packages, decision];

// Render the actual server pages and the client boundary. Commit the effect
// separately to exercise the wait before a browser can mount the file picker.
async function page(route: string, access: { activeOrgId: string | null } | null = { activeOrgId: "shop" }, client = 27) {
  const window = new EventTarget();
  const tab = binding.workspaceBinding(() => window.dispatchEvent(new Event(binding.WORKSPACE_CHANGED)), async () =>
    new Response(null, { status: 409, headers: { "x-scalecad-workspace-changed": "1" } }));
  let state: unknown = null;
  let mount = () => () => {};
  const imports: Record<string, unknown> = {
    react, "react/jsx-runtime": modules("react/jsx-runtime"), "next/link": { default: "a" },
    "@/lib/dal": { verifySession: async () => ({ id: 27 }), getSessionOrganizationAccess: async () => access },
    "@/components/ui/auth-provider": { useAuth: () => ({ user: { id: client } }) },
    "@/lib/workspace-binding": { ...binding, browserWorkspace: tab },
    "@/components/landing/LandingEntry": { LandingEntry: () => "CAD checks" },
    "@/components/workspace/PartWorkspace": { default: () => "CAD checks" },
    "./rfq-packages-client": { RfqPackagesClient: () => "Build package" },
    "@/components/verify/verify-app": { VerifyApp: ({ organizationAccess }: { organizationAccess: typeof access }) =>
      organizationAccess?.activeOrgId ? "CAD checks" : "Verify organization gate" },
    "@/components/ui/button": { Button: ({ children }: { children: unknown }) => react.createElement("button", {}, children) },
    "lucide-react": { Wrench: () => null },
  };
  function load<T>(path: string): T {
    const fileName = path + ".tsx";
    const body = readFileSync(new URL("../../" + fileName, import.meta.url), "utf8");
    const { outputText } = ts.transpileModule(body, {
      fileName, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    });
    const exports = {} as T;
    function resolve(name: string) {
      if (name === "react" && path.endsWith("/check-boundary")) return {
        ...react, useState: () => [state, (next: unknown) => { state = next; }],
        useEffect: (run: typeof mount) => { mount = run; },
      };
      if (name.startsWith("@/components/ui/check-")) return imports[name] ??= load(name.slice(2));
      return imports[name] ?? {};
    }
    runInNewContext(outputText, { exports, require: resolve, window });
    return exports;
  }
  const children = route === decision ? "Build package" : route === repair && react.createElement("div", {}, "Saved analysis",
    react.createElement(load<typeof import("../RepairButton")>("components/RepairButton").default,
      { universalIssues: [{ code: "NOT_SOLID_VOLUME" }], file: null }));
  type ServerPage = { default: (props: { children: unknown }) => React.ReactElement | Promise<React.ReactElement> };
  let view = await load<ServerPage>("app/" + route).default({ children });
  const server = imports["@/components/ui/check-workspace"] as typeof import("./check-workspace");
  while (view.type === server.CheckWorkspace || view.type === server.CheckScope) view = await view.type(view.props);
  return { tab, render: () => renderToStaticMarkup(view) as string, mount: () => mount() };
}

test("the classic check pages mount only after binding and remove file controls on a stale response", async () => {
  for (const route of routes) {
    const desk = await page(route);
    const control = route === repair ? /Choose file to repair/
      : route === packages || route === decision ? /Build package/ : /CAD checks/;
    assert.doesNotMatch(desk.render(), control, route);
    const cleanup = desk.mount();
    assert.deepEqual(desk.tab.identity(), { userId: 27, orgId: "shop" });
    assert.match(desk.render(), control, route);
    const path = route === packages || route === decision ? "rfq-packages" : route === repair ? "validate/repair" : "validate";
    await desk.tab.request("/api/proxy/" + path, { method: "POST" });
    const stopped = desk.render();
    assert.doesNotMatch(stopped, control);
    assert.match(stopped, /Reload workspace/);
    if (route === repair) assert.match(stopped, /Saved analysis/);
    cleanup();
  }
});

test("a previous layout's account cannot open checks for the new session", async () => {
  const desk = await page(analyze, { activeOrgId: "shop" }, 28);
  assert.doesNotMatch(desk.render(), /CAD checks/);
  desk.mount();
  assert.equal(desk.tab.identity(), null);
  assert.match(desk.render(), /Reload workspace/);
});

test("a document already bound to another organization requires a reload", async () => {
  const desk = await page(cost);
  assert(desk.tab.bind(27, "other-shop"));
  desk.render();
  const cleanup = desk.mount();
  assert.equal(desk.tab.identity(), null);
  assert.match(desk.render(), /Reload workspace/);
  assert.doesNotMatch(desk.render(), /CAD checks/);
  cleanup();
});

test("unverified or missing organization leaves Verify's gate and saved analyses accessible", async () => {
  for (const access of [null, { activeOrgId: null }]) {
    for (const route of routes) {
      const desk = await page(route, access);
      desk.render();
      desk.mount();
      const html = desk.render();
      assert.equal(desk.tab.identity(), null);
      assert.doesNotMatch(html, /CAD checks|Choose file to repair|Build package/);
      if (route === verify) assert.match(html, /Verify organization gate/);
      if (route === repair) assert.match(html, /Saved analysis/);
      if (route !== verify) assert.match(html, /Reload workspace/);
      if (access && route !== verify) assert.match(html, /href="\/settings\/organization"/);
    }
  }
});
