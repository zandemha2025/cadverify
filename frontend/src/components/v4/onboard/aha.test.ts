import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import * as material from "../part/material-choice.ts";
import * as model from "../part/model.ts";
import * as routes from "../routes.ts";
import * as firstRun from "./first-run.ts";
import { STAGING_BEFORE, STAGING_MACHINES, STAGING_NOW } from "./fixtures.test-data.ts";

const modules = createRequire(import.meta.url);
const ts = modules("typescript");
const react = modules("react");
const { renderToStaticMarkup } = modules("react-dom/server");
const { outputText } = ts.transpileModule(readFileSync(new URL("./aha.tsx", import.meta.url), "utf8"), {
  fileName: "aha.tsx",
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
});

function compare(request: object, change: object = {}) {
  const page = {
    session: null, canRecheck: true, q: 100, qs: [10, 100], lens: "shop",
    data: { decisionId: "new", machines: STAGING_MACHINES, cost: STAGING_NOW }, ...change,
  };
  const imports: Record<string, unknown> = {
    react, "react/jsx-runtime": modules("react/jsx-runtime"),
    "next/link": { default: ({ children }: { children: string }) => children },
    "../ui": { cx: (...words: unknown[]) => words.filter(Boolean).join(" ") },
    "../part/ctx": { usePart: () => page },
    "../routes": routes, "../part/model": model, "../part/material-choice": material, "./first-run": firstRun,
  };
  const exports = {};
  runInNewContext(outputText, { exports, require: (key: string) => imports[key] ?? {} });
  const { Aha } = exports as typeof import("./aha");
  const rc = { before: STAGING_BEFORE, machines: STAGING_MACHINES, close: () => {}, sessionId: null, ...request };
  return renderToStaticMarkup(react.createElement(Aha, { rc })) as string;
}

test("rechecking a kept file finishes on the returned record without an upload", () => {
  assert.match(compare({ stored: { s: "running" } }), /aria-label="Re-checking"/);
  const done = compare({ stored: { s: "done", record: "new" } });
  assert.doesNotMatch(done, /aria-label="Re-checking"/);
  assert.match(done, /aria-label="The answer"/);
  assert.match(done, /Haas VF-2/);
  for (const price of ["$21.64", "$20.97", "$1.8142", "$1.1792"]) assert.ok(done.includes(price));
});

test("a failed or mismatched machine check ends with a retry and no stale comparison", () => {
  const retry = compare({ stored: { s: "error", msg: "No saved result" } });
  assert.match(retry, /No saved result/);
  const stored = { s: "done", record: "new" };
  for (const html of [
    retry,
    compare({ stored: { ...stored, record: "old" } }),
    compare({ stored }, { data: { decisionId: "new", cost: STAGING_BEFORE, machines: STAGING_MACHINES } }),
    compare({ stored }, { data: { decisionId: "new", cost: STAGING_NOW, machines: [] } }),
    compare({ sessionId: 8 }, { session: { id: 9, status: "done" } }),
  ]) {
    assert.doesNotMatch(html, /aria-label="Re-checking"|\$20\.97|\$21\.64/);
    assert.match(html, /Re-check again/);
  }
});

test("a reselected file follows its own upload even if another check started at the same time", () => {
  const session = { id: 8, status: "running" };
  assert.match(compare({ sessionId: 8 }, { session }), /aria-label="Re-checking"/);
  assert.match(compare({ sessionId: 8 }, { session: { ...session, status: "done" } }), /\$20\.97/);
});

test("the running check keeps complete machine names, including commas and right-to-left text", () => {
  const name = "مصنع, 台中 " + "W".repeat(90);
  const html = compare({ stored: { s: "running" }, machines: [{ id: "mill", name }] });
  assert.ok(html.includes(name));
  assert.match(html, /1 machine</);
  assert.match(html, /kept file, no new check/);
});
