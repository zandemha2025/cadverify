import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import * as words from "../share/words.ts";
import * as cad from "./package-cad.ts";
import type { PackagePreviewItem } from "./api";

const modules = createRequire(import.meta.url);
const ts = modules("typescript");
function load(fileName: string, imports: Record<string, unknown>) {
  const exports = {};
  const { outputText } = ts.transpileModule(readFileSync(new URL(fileName, import.meta.url), "utf8"), {
    fileName, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  runInNewContext(outputText, { exports, require: (key: string) => imports[key] ?? {} });
  return exports;
}

test("a saved file over the package cap stays distinct from absent or unchecked CAD in Share", async () => {
  const react = modules("react");
  const { ShareDialog } = load("../share/share-dialog.tsx", {
    react, "react/jsx-runtime": modules("react/jsx-runtime"), "next/link": { default: "a" },
    "../routes": { R: {} }, "../read-only": { useReadOnly: () => false }, "./words": words,
    "../records/package-cad": cad,
  }) as typeof import("../share/share-dialog");
  for (const [kept, over, reason, packageOnly, text] of [
    [false, true, null, false, "Saved CAD exceeds the package size limit."],
    [false, false, "not_kept", false, "No CAD file found for this record."],
    [false, false, "unreadable", false, "ScaleCAD could not read the file."],
    [false, false, "mismatch", false, "The file does not match the checked part."],
    [false, false, undefined, false, "CAD unavailable."],
    [null, false, null, false, "CAD availability unconfirmed."],
    [true, false, null, true, "CAD available only in an RFQ package."],
    [true, false, null, false, "Anyone with this link"],
  ] as const) {
    const preview = { id: "A", quantity: 4, specs: [], cad_kept: kept, cad_too_large: over, cad_unavailable_reason: reason, cad_package_only: packageOnly };
    const api = load("./api.ts", {
      "@/lib/api-base": { API_BASE: "/api/proxy" },
      "@/lib/workspace-binding": { workspaceFetchRequired: async (path: string) =>
        Response.json(path.endsWith("/preview") ? { items: [preview] } : {}) },
    }) as typeof import("./api");
    const html = modules("react-dom/server").renderToStaticMarkup(react.createElement(ShareDialog, {
      target: { kind: "record", id: "A", name: "軸.step" }, part: await api.partFacts("A"),
    }));
    assert.ok(html.includes(text), text);
    const checkbox = html.match(/<input type="checkbox"[^>]*>/)?.[0];
    assert.ok(checkbox);
    assert.equal(checkbox.includes("disabled"), !kept || packageOnly);
    assert.doesNotMatch(checkbox, /checked/);
    assert.doesNotMatch(html, /has no copy|The CAD file, to download/);
  }
});

test("a later price-only preview keeps the size finding for that record only", () => {
  const price = { id: "A", quantity: 17, cad_kept: null, cad_too_large: false } as PackagePreviewItem;
  const large = { ...price, quantity: 3, cad_kept: false, cad_too_large: true };
  const afterPrice = cad.mergePreview(price, large);
  assert.equal(afterPrice.quantity, 17);
  assert.equal(cad.previewCad(afterPrice.cad_kept, afterPrice.cad_too_large).state, "oversize");
  assert.equal(cad.mergePreview(price, { ...large, id: "B" }).cad_kept, null);
  assert.equal(cad.mergePreview({ ...price, cad_kept: true }, large).cad_too_large, false);
  assert.equal(cad.previewCad(false, undefined).state, "unavailable");
  assert.equal(cad.previewCad(true, true).state, "oversize");
  const prior = { ...large, cad_unavailable_reason: "not_kept" as const, cad_too_large: false };
  assert.equal(cad.mergePreview(price, prior).cad_unavailable_reason, "not_kept");
  assert.deepEqual(cad.previewCounts([large, prior, { ...price, cad_kept: true }, price, undefined, { ...price, cad_kept: false }], 1), {
    available: 1, oversize: 1, absent: 1, unavailable: 1, unknown: 3,
  });
});

test("quick packages include source CAD only after a choice for this record", () => {
  assert.equal(cad.singlePartPackage("A", "same.step", null).includeRawCad, false);
  assert.equal(cad.singlePartPackage("A", "same.step", "A").includeRawCad, true);
  assert.deepEqual(cad.singlePartPackage("B", "same.step", "A"), {
    title: "RFQ package - same.step", decisionIds: ["B"], includeRawCad: false,
  });
});

test("the package builder sends the buyer’s CAD choice independently of cost", async () => {
  const sent: unknown[] = [];
  const api = load("./api.ts", {
    "@/lib/api-base": { API_BASE: "/api/proxy" },
    "@/lib/workspace-binding": { workspaceFetchRequired: async (_path: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      sent.push([body.include_raw_cad, body.include_cost_estimate]);
      return Response.json({ package: { id: "P" } });
    } },
  }) as typeof import("./api");
  for (const requested of [false, true, false]) {
    await api.buildPackage({
      ids: ["A", "B"], title: "Quote", note: "", supplier: "", quantities: {}, replyBy: "",
      requestedBy: { name: "", email: "", company: "" }, cad: requested, cost: false,
    });
  }
  assert.deepEqual(sent, [[false, false], [true, false], [false, false]]);
});

test("ZIP notices identify oversized, missing, unavailable and deliberately omitted files without promising bytes", () => {
  const unavailable = { code: "raw_cad_unavailable", message: "ScaleCAD has no copy of the file" };
  const base = { raw_cad_included: false, metadata: { raw_cad_requested: true }, warnings: [unavailable] };
  const item = (reason: string) => ({ raw_cad: { included: false, reason } });
  const one = (reason: string) => cad.cadNotice({ ...base, items: [item(reason)] });
  assert.match(one("too_large"), /Saved CAD exceeds the package size limit.*CAD omitted/);
  assert.match(one("not_kept"), /No CAD file found for this record.*CAD omitted/);
  assert.match(one("kept_source_unreadable"), /could not read the file/);
  assert.match(one("mismatch"), /does not match the checked part/);
  assert.doesNotMatch(one("mismatch"), /Attach/);
  assert.match(cad.cadNotice({ ...base, raw_cad_included: true }), /Some requested CAD files were unavailable/);
  assert.match(cad.cadNotice({ ...base, warnings: [], raw_cad_included: true }), /Check the ZIP.*cad-not-included\.txt/);
  assert.equal(cad.cadNotice({ ...base, warnings: [], metadata: { raw_cad_requested: false } }), "No CAD requested.");
  assert.match(cad.cadNotice({ ...base, warnings: [], metadata: {} }), /availability unconfirmed/);
  assert.match(cad.cadNotice({ ...base, metadata: {} }), /Requested CAD unavailable/);
});

test("a new draft never offers a ZIP until the server confirms the package", () => {
  const ready = { release_ready: true, stale_count: 0, item_count: 1, approved_count: 1 };
  assert.equal(cad.isDraft(ready), false);
  for (const change of [
    { release_ready: undefined }, { release_ready: false }, { approved_count: 0 },
    { stale_count: 1 }, { approved_count: 0, item_count: 0 }, { item_count: 2 },
  ]) assert.equal(cad.isDraft({ ...ready, ...change }), true);
});

test("Decide only offers automatic download for the current saved choice", () => {
  const approved = { approval_status: "approved", is_stale: false, user_disposition: "supplier" as const };
  assert.equal(cad.offerPackageDownload(approved, true), true);
  assert.equal(cad.offerPackageDownload(approved, false), false);
  assert.equal(cad.offerPackageDownload({ ...approved, supplier_basis_changed: true }, true), false);
  assert.equal(cad.offerPackageDownload({ ...approved, is_stale: true }, true), false);
  assert.equal(cad.offerPackageDownload({ ...approved, is_stale: undefined }, true), false);
  assert.equal(cad.offerPackageDownload({ ...approved, approval_status: "unreviewed" }, true), false);
  assert.equal(cad.offerPackageDownload({ ...approved, user_disposition: null }, false), true);
  assert.equal(cad.offerPackageDownload(null, false), false);
});
