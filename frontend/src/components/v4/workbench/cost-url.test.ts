import test from "node:test";
import assert from "node:assert/strict";
import { R, sectionOf } from "../routes.ts";
import { LEGACY_WORKBENCH, legacyWorkbenchTarget, problemHref, repricedHref, tabOf, wbHref, wbRecord, wbTabHref } from "./cost-url.ts";

const P = "59407484c8e0db62203458be0865d160e763d6dce236b5e6fad0b6924746f588";

test("the cost breakdown lives under its part, beside the part's history", () => {
  assert.equal(R.cost(P), `/app/part/${P}/cost`);
  assert.equal(wbHref(null, P), `/app/part/${P}/cost`);
  assert.equal(wbHref("glass", P), `/app/part/${P}/cost?tab=lines`);
  assert.equal(wbHref("decision", P, { q: 500, proc: null }), `/app/part/${P}/cost?tab=summary&q=500`);
  assert.equal(wbHref("glass", P, { decision: "01M5", proc: "cnc_3axis", q: 50 }), `/app/part/${P}/cost?tab=lines&decision=01M5&proc=cnc_3axis&q=50`);
  assert.equal(wbHref("history", "a b/c"), "/app/part/a%20b%2Fc/cost?tab=history", "the key is one path segment");
  assert.equal(sectionOf(R.cost(P)), "parts");
});

test("tab names: the current ones and the older spellings open the same view", () => {
  assert.equal(tabOf("summary"), "decision");
  assert.equal(tabOf("decision"), "decision");
  assert.equal(tabOf("lines"), "glass");
  assert.equal(tabOf("glass"), "glass");
  assert.equal(tabOf("dfm"), "routing");
  assert.equal(tabOf("routing"), "routing");
  assert.equal(tabOf("nonsense"), null);
  assert.equal(tabOf(null), null);
});

test("old /app/make/workbench links redirect to the part's cost breakdown with every other parameter kept", () => {
  assert.equal(LEGACY_WORKBENCH, "/app/make/workbench");
  assert.equal(
    legacyWorkbenchTarget(new URLSearchParams(`tab=decision&part=${P}&decision=01M56P3X598SYXRY84VKKZAEQ1`)),
    `/app/part/${P}/cost?tab=decision&decision=01M56P3X598SYXRY84VKKZAEQ1`,
  );
  assert.equal(legacyWorkbenchTarget(new URLSearchParams(`part=${P}`)), `/app/part/${P}/cost`);
  assert.equal(legacyWorkbenchTarget({ part: P, tab: "glass", proc: "mjf", q: "50", lens: "cost" }), `/app/part/${P}/cost?tab=glass&proc=mjf&q=50&lens=cost`);
  assert.equal(legacyWorkbenchTarget({ part: P, tab: "routing", issue: "INSUFFICIENT_DRAFT|faces" }), `/app/part/${P}/cost?tab=routing&issue=INSUFFICIENT_DRAFT%7Cfaces`, "the DFM tab still opens the part's problems from there");
  assert.equal(legacyWorkbenchTarget({ tab: "lines" }), null, "no part: the old page decides");
  assert.equal(legacyWorkbenchTarget({ part: "  " }), null);
});

test("Tabs keep the open record, grade and current quantity without carrying unrelated parameters", () => {
  const grade = "PA12 · فيلم & 複合材";
  const from = new URLSearchParams({ proc: "cnc_3axis", material: grade, q: "10", decision: "older", unrelated: "x" });
  const to = (id: string | undefined, q: number | null) => new URL(wbTabHref("glass", P, { decision: id }, q, from), "https://example.invalid").searchParams;
  assert.deepEqual(Object.fromEntries(to("older", 100)), { tab: "lines", decision: "older", proc: "cnc_3axis", material: grade, q: "100" });
  assert.deepEqual(Object.fromEntries(to("newer", 10)), { tab: "lines", decision: "newer", q: "10" });
  assert.deepEqual(Object.fromEntries(to(undefined, null)), { tab: "lines" });
  from.delete("decision");
  assert.equal(to("saved", 10).get("material"), grade);
  assert.equal(to("saved", 10).get("decision"), "saved");
});

test("A legacy problem link still belongs to the requested record after redirect", () => {
  const chosen = problemHref(P, "01WHATIF", "thin wall");
  assert.equal(chosen, R.part(P, "01WHATIF") + "&problem=thin%20wall");
  assert.equal(problemHref(P, "01BASE", null), R.part(P, "01BASE") + "&problems=all");
  assert.equal(problemHref(P, null, null), R.part(P) + "?problems=all");
});

test("a redesign link keeps the issue and method with the selected cost record", () => {
  for (const record of ["01EARLIER", "01LATER", null]) {
    const link = new URL(problemHref(P, record, "draft angle", "mold / press"), "https://example.invalid");
    assert.equal(link.pathname, R.part(P));
    assert.equal(link.searchParams.get("record"), record);
    assert.equal(link.searchParams.get("method"), "mold / press");
    assert.equal(link.searchParams.get("problem"), "draft angle");
    assert.equal(problemHref(P, record, null, "mold"), problemHref(P, record, null));
  }
});

test("fresh price links never bind a local estimate to a different saved run", () => {
  const local = wbRecord({ decision: null, localId: "only-here" });
  const prior = wbRecord({ decision: { id: "prior" }, localId: null });
  assert.deepEqual(local, { local: "only-here" });
  assert.deepEqual(prior, { decision: "prior" });
  const href = (sp: string) => new URL(R.cost(P) + "?" + sp, "https://example.invalid");
  const url = href("tab=lines&decision=prior&proc=fdm&material=ABS&q=10");
  const next = repricedHref(P, url, prior, local);
  assert.equal(next, R.cost(P) + "?tab=lines&proc=fdm&material=ABS&q=10&local=only-here");
  const from = new URL(next!, url);
  const tab = wbTabHref("history", P, local, 10, from.searchParams);
  assert.equal(tab, R.cost(P) + "?tab=history&local=only-here&proc=fdm&material=ABS&q=10");
  assert.equal(repricedHref(P, from, local, { decision: "new" }), R.cost(P) + "?tab=lines&proc=fdm&material=ABS&q=10&decision=new");
  assert.equal(repricedHref(P, from, { local: "another" }, prior), null);
  assert.equal(repricedHref(P, href("decision=other"), prior, local), null);
  assert.equal(repricedHref(P, href("local=&decision=prior"), prior, local), null);
  assert.equal(repricedHref("other", url, prior, local), null);
});
