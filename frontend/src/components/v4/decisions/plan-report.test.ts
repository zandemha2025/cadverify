import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import * as routes from "../routes.ts";
import * as domain from "./domain.ts";
import * as files from "./plan-files.ts";
import * as target from "./plan-target.ts";
import * as simulation from "./simulation.ts";

const modules = createRequire(import.meta.url);
const ts = modules("typescript");
const react = modules("react");
const { renderToStaticMarkup } = modules("react-dom/server");
const record = {
  id: "scenario-1", sector: "tooling", title: "Fixture", version: 1, latest_version: 1,
  integrity: true, stale: true, recheck_footwear: true, status: "hold", pending_reviews: [], reviews: [],
  summary: "A tooling option fits the modeled limits.",
  inputs: { tooling: { facility: { site: "Y" } }, portfolio: {} },
  report: {
    status: "review", summary: "A tooling option fits the modeled limits.",
    assumptions: [], denied_actions: [], metrics: [], blockers: [], portfolio: {},
    worksheets: { sites: { rows: 1, unique: 1, file_sha256: "1".repeat(64) } },
    sector: {
      facility_status: "review", transfer_status: "review",
      options: [{
        action: "refurbish", plan: "review", calendar: { arrival_min: 582, assignments: [], unbooked: [] },
      }],
    },
  },
};

function render(saved: typeof record, library = false) {
  const blank = () => null;
  const imports: Record<string, unknown> = {
    react, "react/jsx-runtime": modules("react/jsx-runtime"),
    "next/link": { default: "a" },
    "next/navigation": { useRouter: blank, useSearchParams: () => new URLSearchParams(library ? "" : "scenario=scenario-1") },
    "lucide-react": { ArrowLeft: blank, ChevronRight: blank, Download: blank },
    "../shell": { useShell: () => ({ organization: { org_role: "member" } }) },
    "@/components/ui/auth-provider": { useAuth: () => ({ user: { role: "analyst" } }) },
    "./data": {
      useRead: (path: string | null) => ({
        data: path?.startsWith("/planning/scenarios?") ? { scenarios: [saved] } : path ? saved : null,
        retry: blank,
      }),
      useOperation: () => ({}), useRequests: () => ({}),
    },
    "./plan-quantity-check": { QuantityCheck: blank },
    "./use-usage-refresh": { useUsageRefresh: blank },
    "../routes": routes, "./domain": domain, "./simulation": simulation, "./plan-target": target,
    "./plan-fields": { PlanFields: blank }, "./plan-pilot": { Pilot: blank },
    "./plan-files": files, "./plan-material": { MaterialReview: blank },
  };
  for (const name of ["components", "facts", "plan-finance", "plan-worksheets", "plan-report", "planning"]) {
    const fileName = "./" + name + ".tsx";
    const { outputText } = ts.transpileModule(readFileSync(new URL(fileName, import.meta.url), "utf8"), {
      fileName, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    });
    const exports = {};
    runInNewContext(outputText, { exports, require: (key: string) => imports[key] ?? {} });
    imports["./" + name] = exports;
  }
  const { Planning } = imports["./planning"] as typeof import("./planning");
  return renderToStaticMarkup(react.createElement(Planning)) as string;
}

test("a stale result keeps its record and withholds the saved arrival and worksheet recommendation", () => {
  const original = structuredClone(record);
  const html = render(record);
  assert.match(html, /data-state="hold"/);
  assert.doesNotMatch(html, /data-state="review"|fits the modeled limits|Modeled arrival|Ready for simulation review/);
  assert.match(html, /Recorded inputs/);
  assert.match(html, /Historical calculation/);
  assert.match(html, /Replay version 1/);
  assert.match(html, /Download current rows/);
  assert.doesNotMatch(html, /Review packet/);
  assert.deepEqual(record, original);
  const current = render({ ...record, stale: false, recheck_footwear: false, status: "review" });
  assert.match(current, /data-state="review"/);
  assert.match(current, /Modeled arrival/);
  assert.match(current, /Ready for simulation review/);
});

test("the library withholds the same outdated recommendation as the opened result", () => {
  const html = render(record, true);
  assert.match(html, /data-state="hold"/);
  assert.doesNotMatch(html, /fits the modeled limits/);
  assert.match(render({ ...record, stale: false, recheck_footwear: false, status: "review" }, true), /fits the modeled limits/);
});
