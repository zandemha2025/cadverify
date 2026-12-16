import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import * as measurements from "../measurements.ts";
import * as names from "../process-names.ts";
import * as routes from "../routes.ts";
import * as viewer from "../viewer-access.ts";
import * as batch from "./batch.ts";
import * as domain from "./domain.ts";

const modules = createRequire(import.meta.url);
const ts = modules("typescript");
const react = modules("react");
const { renderToStaticMarkup } = modules("react-dom/server");
const id = "01JZM1RQ9WCD5Y63C4NQX23T2B";
const when = "2026-01-02T12:00:00Z";
const row = {
  id, design: { part_number: "Fixture 約", revision: "B" }, program: "مصنع", version: 2, active: true,
  status: "reviewed", source_time: when, owner: 1, owner_label: "Test", author: 1, blockers: [],
  requirements: { quantity: 10, process: "fdm", material: "ABS", tolerance_class: "medium" },
  permissions: ["read", "admin", "write", "engineering", "release"],
  review_authority: { engineering: { id: "seat" } },
  decision: {
    id: "decision", author: 1, created_at: when, status: "reviewed", snapshot_hash: "a".repeat(64),
    release_ready: true, missing_seats: [], reviews: [
      { id: "review", seat: "engineering", actor: 7, grant_id: "seat", action: "approve", created_at: when },
    ],
  },
};

function queue(estimate: { unit_cost_usd: number; quantity: number } | null = null) {
  const usage = { ...row, estimate };
  let query = "";
  const state = { organization: { org_role: "admin" }, uploadAccess: "ready", checkBlocked: null as string | null };
  const blank = () => null;
  const imports: Record<string, unknown> = {
    react, "react/jsx-runtime": modules("react/jsx-runtime"),
    "next/link": { default: ({ href, children }: { href: string; children: unknown }) => react.createElement("a", { href }, children) },
    "next/navigation": { useRouter: blank, useSearchParams: () => new URLSearchParams(query) },
    "lucide-react": new Proxy({}, { get: () => blank }),
    "../shell": { useShell: () => state },
    "@/components/ui/auth-provider": { useAuth: () => ({ user: { id: 7, role: "analyst" } }) },
    "../measurements": measurements,
    "../routes": routes, "../viewer-access": viewer, "../process-names": names, "./domain": domain, "./batch": batch,
    "./data": {
      useRead: (path: string | null) => ({
        data: path?.startsWith("/usages?") ? { items: [usage], count: 1 }
          : path?.endsWith("/history") ? { requirements: [] } : path ? usage : null,
      }),
      useOperation: () => ({}),
    },
    "./use-usage-refresh": { useUsageRefresh: blank },
    "./requirements": { Register: () => "Registration form" },
    "./batch-prices": { BatchPrices: () => "Batch form" },
    "./geometry": { Geometry: () => "Mounted preview" },
    "./facts": { SourceData: blank },
  };
  for (const name of ["components", "authority", "record", "queue"]) {
    const fileName = "./" + name + ".tsx";
    const { outputText } = ts.transpileModule(readFileSync(new URL(fileName, import.meta.url), "utf8"), {
      fileName, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    });
    const exports = {};
    runInNewContext(outputText, { exports, URLSearchParams, require: (key: string) => imports[key] ?? {} });
    imports["./" + name] = exports;
  }
  const { DecisionQueue } = imports["./queue"] as typeof import("./queue");
  return (params = "", mode = "ready", readOnly = false): string => {
    query = params;
    state.uploadAccess = mode;
    state.checkBlocked = readOnly ? "Read only" : null;
    return renderToStaticMarkup(react.createElement(DecisionQueue));
  };
}

test("a saved queue URL follows current access even while the same writable record is cached", () => {
  const show = queue();
  const record = "usage=" + id;
  for (const [mode, readOnly] of [["ready", false], ["controlled", false], ["controlled", true], ["viewer", true], ["ready", false]] as const) {
    const standard = mode === "ready";
    const list = show("", mode, readOnly);
    assert.match(list, /Fixture 約/);
    assert.match(list, /No current estimate/);
    assert.equal(list.includes("Calculate selected uses"), standard);
    assert.equal(list.includes("Register a use"), standard);
    assert.equal(show("new=1", mode, readOnly).includes("Registration form"), standard);
    assert.equal(show("batch=1", mode, readOnly).includes("Batch form"), standard);
    const detail = show(record, mode, readOnly);
    assert.match(detail, /History/);
    assert.equal(detail.includes("Mounted preview"), mode !== "controlled");
    assert.equal(detail.includes("Withdraw review"), !readOnly);
    assert.equal(detail.includes("Review supplier access"), standard);
    assert.equal(detail.includes("Recalculate this use"), standard);
    assert.equal(detail.includes("Record price evidence"), standard);
  }
});

test("the queue and the saved use render the same price below a cent", () => {
  const show = queue({ unit_cost_usd: 0.004, quantity: 10 });
  const list = show();
  assert.match(list, /\$0\.004/);
  assert.match(list, /USD each · 10 units/);
  const detail = show("usage=" + id);
  assert.match(detail, /\$0\.004/);
  assert.match(detail, /Estimated USD each/);
});
