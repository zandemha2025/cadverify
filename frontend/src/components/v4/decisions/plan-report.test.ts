import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import * as viewer from "../viewer-access.ts";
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
    "../viewer-access": viewer,
    "../shell": { useShell: () => ({ organization: { org_role: "member" } }) },
    "@/components/ui/auth-provider": { useAuth: () => ({ user: { role: "analyst" } }) },
    "./data": {
      useRead: (path: string | null) => ({
        data: path?.startsWith("/planning/scenarios?") ? { scenarios: [saved] } : path ? saved : null,
        retry: blank,
      }),
      useOperation: () => ({}), useRequests: () => ({}),
    },
    "./plan-portfolio": { Replenishment: blank },
    "./plan-quantity-check": { QuantityCheck: blank },
    "./use-usage-refresh": { useUsageRefresh: blank },
    "../routes": routes, "./domain": domain, "./simulation": simulation, "./plan-target": target,
    "./plan-fields": { PlanFields: blank }, "./plan-pilot": { Pilot: blank },
    "./plan-files": files, "./plan-material": { MaterialReview: blank },
  };
  for (const name of ["components", "facts", "plan-finance", "plan-worksheets", "plan-industrial", "plan-report", "planning"]) {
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

function optionCard(costs: Record<string, unknown>, target: number | null = null) {
  const current = structuredClone(record);
  current.stale = current.recheck_footwear = false;
  Object.assign(current.inputs.tooling, { target_cents_per_pair: target });
  Object.assign(current.report.sector.options[0], {
    plan: "hold", required_min: 552, short_min: 102, cycles_short: 0,
    total_cents: null, rounded_pair_cents: null, fee_ceiling_cents: null, over_target_cents: null,
    fee_by_size_cents: {}, ...costs,
  });
  const card = render(current).match(/<article class="plan-choice">[\s\S]*?<\/article>/);
  assert.ok(card);
  return card[0];
}

test("unknown option costs keep the timing visible and omit empty fee details", () => {
  const card = optionCard({});
  assert.match(card, /Cost unknown/);
  assert.match(card, /552 min required · 102 min short/);
  assert.doesNotMatch(card, /Fee by size|Maximum separate fee|per accepted pair|\$0\.00/);
  const known = optionCard({ total_cents: 28080, rounded_pair_cents: 156 });
  assert.match(known, /\$280\.80/);
  assert.match(known, /\$1\.56 per accepted pair/);
  assert.match(known, /No target entered/);
  assert.doesNotMatch(known, /Cost unknown|matches the target/);
});

test("confirmed zeroes keep the option fee, allocation, pair cost and exact target comparison", () => {
  const card = optionCard({
    total_cents: 0, rounded_pair_cents: 0, fee_ceiling_cents: 0, over_target_cents: 0,
    variance_cents: 0, fee_by_size_cents: { S: 0 },
  }, 0);
  assert.match(card, /Maximum separate fee · \$0\.00/);
  assert.match(card, /\$0\.00 per accepted pair/);
  assert.match(card, /Fee by size/);
  assert.match(card, /Order cost matches the target/);
  assert.doesNotMatch(card, /Cost unknown|No target entered/);
});

test("the shift card accounts for earlier work and shows setup only on the first transfer batch", () => {
  const held = optionCard({ shift_needed_min: 642, short_min: 582,
    calendar: { arrival_min: null, assignments: [], unbooked: [{ id: "M", reason: "not enough shift time" }] },
  });
  assert.match(held, /552 min required for this order/);
  assert.match(held, /90 min already committed/);
  assert.match(held, /642 min in total · 582 min short/);
  assert.doesNotMatch(held, /No jobs fit|Modeled arrival/);
  const split = optionCard({ shift_needed_min: 642, short_min: 0, calendar: {
    arrival_min: 582, assignments: [{
      id: "M", resources: ["tool"], setup_min: 135, start: 0, end: 403, batches: [
        { start: 0, end: 235 }, { start: 235, end: 335 }, { start: 335, end: 403 },
      ],
    }], unbooked: [],
  } });
  assert.equal(split.match(/including 135 min setup/g)?.length, 1);
  assert.match(split, /Batch 3 of 3 · tool · 68 min/);
  assert.doesNotMatch(split, /68 min including/);
});

test("supply routes keep the order, amount and site separate in a right-to-left layout", () => {
  const example = structuredClone(record);
  example.sector = "spares";
  example.stale = example.recheck_footwear = false;
  const terms = { currency: "USD", quantity: 10, horizon_day: 30 };
  Object.assign(example.inputs, { spares: {
    calendar: { site: "ورشة 2", setup_min: 5 }, commodity: "Group 1", review_day: 10,
    alternatives: [terms, terms], cost: { currency: "USD" },
  } });
  Object.assign(example.report.sector, { alternatives: [
    { route: "stock", plant: null, total_cents: 10025 },
    { route: "local", plant: null, total_cents: null, reason: "site ineligible" },
  ] });
  const html = render(example);
  assert.match(html, /Physical site · <bdi>ورشة 2<\/bdi>/);
  assert.match(html, /<section aria-label="Supply routes" dir="ltr">/);
  assert.match(html, /<b>Stock<\/b> · \$100\.25/);
  assert.match(html, /10 pieces · Through day 30 · USD/);
  assert.match(html, /<b>Local<\/b> · <bdi>Unknown site<\/bdi>/);
  assert.doesNotMatch(html, /<\/b> · Stock ·/);
});
