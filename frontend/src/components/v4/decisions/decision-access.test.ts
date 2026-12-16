import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import * as routes from "../routes.ts";
import * as viewer from "../viewer-access.ts";

const modules = createRequire(import.meta.url);
const ts = modules("typescript");
const react = modules("react");
const { renderToStaticMarkup } = modules("react-dom/server");
const sources = ["components", "control-center"].map((name) => {
  const fileName = "./" + name + ".tsx";
  const { outputText } = ts.transpileModule(readFileSync(new URL(fileName, import.meta.url), "utf8"), {
    fileName, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  return { name, outputText };
});

function page(mode: string, orgRole = "admin", role = "analyst", blocked = false) {
  const reads: string[] = [];
  const imports: Record<string, unknown> = {
    react, "react/jsx-runtime": modules("react/jsx-runtime"),
    "next/link": { default: "a" }, "next/navigation": { usePathname: () => routes.R.controls },
    "../routes": routes, "../viewer-access": viewer,
    "../shell": { useShell: () => ({
      organization: { org_role: orgRole, org_id: "org", name: "Fixture" },
      uploadAccess: mode, checkBlocked: blocked || orgRole === "viewer" ? "Read-only" : null,
    }) },
    "@/components/ui/auth-provider": { useAuth: () => ({ user: { id: 7, role } }) },
    "./data": { useRead: (path: string) => { reads.push(path); return {}; } },
  };
  for (const { name, outputText } of sources) {
    const exports = {};
    runInNewContext(outputText, { exports, require: (key: string) => imports[key] ?? {} });
    imports["./" + name] = exports;
  }
  const { Workspace } = imports["./components"] as typeof import("./components");
  const { ControlCenter } = imports["./control-center"] as typeof import("./control-center");
  const html: string = renderToStaticMarkup(react.createElement(Workspace, {}, react.createElement(ControlCenter)));
  const links = Array.from(html.matchAll(/href="([^"]+)"/g), (m) => m[1]);
  return { links, reads, html };
}

test("a restricted workspace links only to available decision screens", () => {
  const { queue, sourcing, controls } = routes.R;
  assert.deepEqual(page("paused").links, [sourcing, controls]);
  assert.deepEqual(page("controlled").links, [queue, sourcing, controls]);
  assert.deepEqual(page("controlled", "member").links, [queue, sourcing]);
  assert.deepEqual(page("controlled", "viewer").links, [queue]);
  assert.deepEqual(page("paused", "viewer").links, []);
  assert.deepEqual(page("ready").links, routes.TABS.decisions.map((tab) => tab.href));
  assert.deepEqual(page("paused").reads, ["/tenant-controls?organization=org", "/tenant-controls/administration?organization=org"]);
});

test("losing account permission closes administration even with a previous organization role", () => {
  for (const mode of ["paused", "controlled", "viewer"]) {
    const result = page(mode, "admin", "admin", true);
    assert.deepEqual(result.reads, []);
    assert.match(result.html, /Administrator access required/);
    assert.ok(!result.links.includes(routes.R.controls));
    if (mode !== "viewer") assert.ok(!result.links.includes(routes.R.sourcing));
  }
});
