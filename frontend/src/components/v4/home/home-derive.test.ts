/**
 * Home and Parts derivations: the queue appears only from known signals, the
 * machine verdict precedence, filters, and the URL round trip.
 * Run: node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test src/components/v4/home/home-derive.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildQueue, homeFacts, recentRows, setupSteps, rateCardName, type HomeInput } from "./home-derive.ts";
import {
  countBy,
  filterFromSearch,
  gapLine,
  matches,
  NO_FILTER,
  partQuery,
  partsFacts,
  priceText,
  searchFromFilter,
  tidyReason,
  VERDICT_FILTERS,
  verdictOf,
} from "./parts-derive.ts";
import type { MakeSummary, PartRow, RecordRow } from "./model.ts";
import { shortWhen, sizeText, wayName } from "./words.ts";

const EMPTY: HomeInput = {
  records: null,
  recordsMore: false,
  parts: null,
  partsTotal: null,
  make: null,
  machines: null,
  changes: null,
  actuals: null,
  posture: null,
  rates: null,
  programs: null,
  withVolume: null,
};

function part(over: Partial<PartRow> = {}): PartRow {
  return {
    part_key: "a".repeat(64),
    filename: "bracket.stl",
    file_type: "stl",
    lifecycle_state: "Costed",
    recommended_route: { process: "cnc_3axis", material: "6061-T6 Aluminum", source: "costed" },
    unit_cost: { usd: 19.05, qty: 10, withheld: false, withheld_reason: null, validated: false },
    findings: { total: 1, critical: 0, advisory: 1, info: 0, scoped_process: "cnc_3axis" },
    provenance_posture: null,
    route_blocker_count: 0,
    cost_decision: { id: "D1" },
    analysis: { id: "A1" },
    updated_at: "2026-10-18T04:16:00Z",
    ...over,
  };
}

function rec(over: Partial<RecordRow> = {}): RecordRow {
  return { id: "R1", mesh_hash: "m".repeat(64), filename: "bracket.stl", label: null, make_now_process: "fdm", created_at: "2026-10-18T05:00:00Z", approval_status: "unreviewed", ...over };
}

const MAKE: MakeSummary = { makeable_in_house: 7, makeable_outside: 0, needs_capability: 2, not_makeable: 1, unknown: 0, geometry_invalid: 0, total: 10, stale_count: 7, stale: true, truncated: false };

test("nothing loaded → no queue items, no facts (unknown is never zero)", () => {
  assert.deepEqual(buildQueue(EMPTY), []);
  assert.deepEqual(homeFacts(EMPTY, null), []);
});

test("a known zero machine count asks for machines; an unknown one doesn't", () => {
  assert.equal(buildQueue({ ...EMPTY, machines: [] })[0].key, "machines");
  assert.equal(buildQueue({ ...EMPTY, machines: null }).length, 0);
});

test("queue order and content come from real signals", () => {
  const q = buildQueue({
    ...EMPTY,
    records: [rec(), rec({ id: "R2", approval_status: "approved" })],
    parts: [part(), part({ part_key: "b".repeat(64), filename: "shell.stl", unit_cost: { usd: null, qty: 10, withheld: true, withheld_reason: "24 faces (100.0%) below 1.5mm min wall for ded. Thinnest: 0.5mm.", validated: false }, route_blocker_count: 1 })],
    make: MAKE,
    machines: [{ name: "Haas VF-2", process: "cnc_3axis", count: 1, hourly_rate_usd: 85 }],
    changes: [],
    actuals: 0,
    rates: { using_governed: false, source: "default_rate_card_v0", provenance: "default" },
    posture: { measured: 0, shop: 0, user: 8, default: 64, total: 72 },
  });
  assert.deepEqual(q.map((i) => i.key), ["stale", "design", "capability", "out", "rates", "review", "actuals"]);
  const design = q.find((i) => i.key === "design")!;
  assert.equal(design.title, "shell.stl needs a design change");
  assert.equal(design.short, "Walls down to 0.5 mm, under the 1.5 mm min wall for metal deposition (DED) (24 mesh triangles)");
  assert.equal(design.act.label, "See why, on the part");
  const review = q.find((i) => i.key === "review")!;
  assert.equal(review.title, "1 record not reviewed");
  assert.equal(review.short, "1 approved");
  assert.equal(q.find((i) => i.key === "rates")!.short, "Default rate card (v0) · 8 of 72 cost inputs yours");
});

test("a changed supplier price reopens review without asking for another CAD check", () => {
  const changed = rec({ approval_status: "approved", user_disposition: "supplier", supplier_basis_changed: true });
  const review = buildQueue({ ...EMPTY, records: [changed] }).find((item) => item.key === "review")!;
  assert.equal(review.short, "0 approved");
  assert.match(review.meta, /supplier price/);
  assert.doesNotMatch(review.meta, /Recheck/);
  assert.match(recentRows([changed], new Date("2026-12-01T12:00:00Z"))[0].sub, /supplier terms changed/);
});

test("governed rates and approved records produce no nudges", () => {
  const q = buildQueue({ ...EMPTY, records: [rec({ approval_status: "approved" })], actuals: 2, rates: { using_governed: true, source: "x", provenance: "user" } });
  assert.deepEqual(q, []);
});

test("facts list only loaded counts, with links", () => {
  const f = homeFacts({ ...EMPTY, partsTotal: 9, records: [rec()], recordsMore: true, machines: [{ name: "a", process: "fdm", count: 2, hourly_rate_usd: null }] }, 3);
  assert.deepEqual(f.map((x) => `${x.n} ${x.t}`), ["3 need attention", "9 parts", "1+ records", "2 machines"]);
});

test("recent records label the quantity used for the process, even when the part opens at 100", () => {
  for (const [quantities, label] of [
    [[100, 1, 1000], "Filament printing (FDM/FFF) for 1 part"],
    [[12000, 10000], "Filament printing (FDM/FFF) for 10,000 parts"],
    [[], "Filament printing (FDM/FFF)"],
  ] as const) {
    const [row] = recentRows([rec({ quantities: [...quantities] })]);
    assert.equal(row.sub, label + " · not reviewed");
  }
});

test("a saved choice names its own quantity and process instead of the cheapest one-off", () => {
  const chosen = rec({ quantities: [1, 100], user_disposition_label: "Keep buying from our supplier",
    user_disposition: "supplier", approval_status: "approved", disposition_basis: { supplier: true, quantity: 100 } });
  assert.equal(recentRows([chosen])[0].sub, "Keep buying from our supplier · 100 parts · approved");
  assert.equal(recentRows([{ ...chosen, supplier_basis_changed: true }])[0].sub,
    "Keep buying from our supplier · 100 parts · supplier terms changed");
  assert.equal(recentRows([{ ...chosen, disposition_basis: null }])[0].sub,
    "Keep buying from our supplier · approved");
});

test("recent rows say what was picked and where the record stands, and open the part", () => {
  const now = new Date("2026-10-18T12:00:00");
  const rows = recentRows([rec({ user_disposition_label: "Make in-house", disposition_basis: { process: "cnc_3axis", quantity: 10 } }), rec({ id: "R2", mesh_hash: "n".repeat(64), make_now_process: null, is_stale: true })], now);
  assert.equal(rows[0].sub, "Make in-house · 3-axis milling for 10 parts · decided");
  assert.equal(rows[1].sub, "No price · out of date");
  assert.equal(rows[0].href, `/app/part/${"m".repeat(64)}?record=R1`, "open this exact price on the part");
});

test("a part checked again shows once, at its latest record; a record without a part opens the record", () => {
  const rows = recentRows([rec({ id: "R3", make_now_process: "mjf" }), rec({ id: "R1" }), rec({ id: "R2", mesh_hash: null as unknown as string })]);
  assert.deepEqual(rows.map((r) => r.id), ["R3", "R2"]);
  assert.equal(rows[1].href, "/app/parts/records/R2");
});

test("setup: new org locks programs and actuals; failures say so", () => {
  const s = setupSteps({ ...EMPTY, records: [], machines: [], rates: { using_governed: false, source: "default_rate_card_v0", provenance: "default" } }, {});
  assert.deepEqual(s.map((x) => x.state), ["needed", "optional", "locked", "locked"]);
  const f = setupSteps({ ...EMPTY, records: [rec()], programs: 0, withVolume: 2 }, { machines: true, actuals: true });
  assert.deepEqual(f.map((x) => x.state), ["done", "failed", "optional", "failed"]);
  assert.equal(setupSteps({ ...EMPTY, records: [rec()] }, {})[3].state, "loading");
  assert.equal(f[2].meta, "2 parts with a yearly volume · 0 programs");
});

test("rate card names", () => {
  assert.equal(rateCardName({ using_governed: false, source: "default_rate_card_v0", provenance: "default" }), "Default rate card (v0)");
  assert.equal(rateCardName({ using_governed: true, source: "governed", provenance: "user" }), "Your rate card");
});

test("verdict: a blocked route wins over the machine bucket", () => {
  const blocked = part({ unit_cost: { usd: null, qty: 10, withheld: true, withheld_reason: "below 1.5mm min wall", validated: false } });
  const v = verdictOf(blocked, { verdict: "makeable_in_house", stale: true, gap: null });
  assert.equal(v.key, "design");
  assert.equal(v.label, "Thicker wall needed");
  assert.equal(v.stale, true);
  assert.equal(priceText(blocked), "—");
});

test("verdict: buckets map to plain labels; no bucket row is 'No machine check', never 'Not checked'", () => {
  assert.equal(verdictOf(part(), { verdict: "makeable_in_house", stale: false, gap: null }).label, "On your machines");
  assert.equal(verdictOf(part(), { verdict: "environment_excluded", stale: false, gap: null }).key, "out");
  assert.equal(verdictOf(part(), null).label, "No machine check");
  assert.equal(VERDICT_FILTERS.find((f) => f.key === "unknown")?.label, "No machine check");
  assert.equal(priceText(part()), "$19.05 at 10");
  assert.equal(partQuery(part()), "?record=D1&lens=make&qty=10");
  assert.equal(partQuery(part({ unit_cost: null })), "?record=D1");
  assert.equal(partQuery(part({ cost_decision: null, unit_cost: null })), "");
  const big = verdictOf(part(), { verdict: "makeable_not_on_owned", stale: false, gap: { gap: [{ gate: "envelope", axis: "minimum_width_mm", need: 268.81, have: 254.0000001, human: "x" }] } });
  assert.equal(big.label, "Bigger machine");
  assert.equal(big.where, "Needs 269 mm; your machines take 254 mm");
  assert.equal(gapLine({ gate: "material", axis: "material", need: "PEEK", have: ["steel"], human: "not qualified for PEEK" }), "Your machines aren't set up for PEEK");
});

test("filters, search over name and part id, counts", () => {
  const a = part();
  const b = part({ part_key: "ffee" + "0".repeat(60), filename: "Shell.STL", findings: null, lifecycle_state: "Drafted", unit_cost: null });
  const va = verdictOf(a, { verdict: "makeable_in_house", stale: true, gap: null });
  const vb = verdictOf(b, null);
  assert.equal(matches(b, vb, { ...NO_FILTER, q: "shell" }), true);
  assert.equal(matches(b, vb, { ...NO_FILTER, q: "ffee" }), true);
  assert.equal(matches(a, va, { ...NO_FILTER, q: "shell" }), false);
  assert.equal(matches(b, vb, { ...NO_FILTER, finds: "with" }), false);
  assert.equal(matches(b, vb, { ...NO_FILTER, finds: "none" }), false, "unknown findings are neither with nor without");
  assert.equal(matches(b, vb, { ...NO_FILTER, stage: "drafted" }), true);
  assert.equal(matches(a, va, { ...NO_FILTER, machines: "stale" }), true);
  const c = countBy([va, vb]);
  assert.equal(c.in, 1);
  assert.equal(c.unknown, 1);
  assert.equal(c.stale, 1);
  assert.deepEqual(partsFacts(2, 1, c).map((f) => `${f.n} ${f.t}`), ["2 parts", "1 costed", "1 on your machines as drawn"]);
});

test("filter round-trips through the URL and rejects junk", () => {
  const f = { q: "disk", stage: "costed" as const, finds: "with" as const, machines: "design" as const };
  const s = searchFromFilter(f);
  assert.equal(s, "?q=disk&stage=costed&findings=with&machines=design");
  assert.deepEqual(filterFromSearch(new URLSearchParams(s)), f);
  assert.deepEqual(filterFromSearch(new URLSearchParams("?machines=hack&stage=x")), NO_FILTER);
  assert.equal(searchFromFilter(NO_FILTER), "");
});

test("words", () => {
  assert.equal(wayName("cnc_turning"), "Turning");
  assert.equal(wayName("new_process"), "New process");
  assert.equal(tidyReason("24 faces (100.0%) below 1.5mm min wall for ded. Thinnest: 0.5mm."), "Walls down to 0.5 mm, under the 1.5 mm min wall for metal deposition (DED) (24 mesh triangles)");
  // op-15: the engine counts mesh triangles, not CAD faces; the thinnest wall leads, as the engine wrote it.
  assert.equal(
    tidyReason("88058 mesh triangles (97.0%) below 0.8mm min wall for 3-axis milling. Thinnest: 0.364mm."),
    "Walls down to 0.364 mm, under the 0.8 mm min wall for 3-axis milling (88,058 mesh triangles)",
  );
  assert.equal(tidyReason("12 mesh triangles (3.1%) below 1.2mm for FDM printing. Thinnest: 0.7999mm. Thin walls may warp."), "Walls down to 0.7999 mm, under the 1.2 mm recommended for FDM printing (12 mesh triangles)");
  assert.equal(sizeText([20, 15.2, 6.04]), "20 × 15 × 6 mm");
  assert.equal(shortWhen("2026-10-17T05:00:00", new Date("2026-10-18T12:00:00")), "Oct 17");
});

test("the part preview identifies the job shop even if the owner's price is identical", async () => {
  const { peekFigs } = await import("./parts-derive.ts");
  const row = part();
  const v = verdictOf(row, { verdict: "makeable_in_house", stale: false, gap: null });
  const pick = { process: "cnc_3axis", material: "6061-T6 Aluminum", unit_cost_usd: 19.05,
    same_process_outside: true, lead_low_days: 7, lead_high_days: 10 };
  const report = {
    estimates: [{ process: pick.process, material: pick.material, quantity: 10, unit_cost_usd: 19.05,
      confidence: { low_usd: 16, high_usd: 22, validated: true, n_samples: 8 } }],
    decision: { recommendation: { "10": pick } },
    verification: { per_route: { cnc_3axis: { verdict: "makeable_in_house", best_machine: "Fixture mill" } } },
  };
  const detail = { id: "D1", result: report };
  const figs = peekFigs(row, v, detail);
  assert.equal(figs[0].v, "$19.05");
  assert.match(figs[0].s ?? "", /job shop/i);
  assert.ok(!figs.some((f) => f.k === "Range"));
  assert.match(JSON.stringify(figs), /7–10 days/);
  const prior = { ...detail, id: "D2" };
  assert.doesNotMatch(JSON.stringify(peekFigs(row, v, prior)), /Fixture mill|7–10 days|job shop|real cost records/i);
});

test("Home review opens the exact unreviewed price, never the newest unrelated check", () => {
  const item = buildQueue({ ...EMPTY, records: [rec({ id: "old+1" })] }).find((i) => i.key === "review")!;
  assert.equal(item.parts?.[0].href, `/app/part/${"m".repeat(64)}?record=old%2B1`);
  const noHash = rec({ id: "only", filename: "x".repeat(48), mesh_hash: "" });
  const noPart = buildQueue({ ...EMPTY, records: [noHash] }).find((i) => i.key === "review")!;
  assert.equal(noPart.parts?.[0].href, "/app/parts/records/only");
});

test("a part preview only shows the range for the exact grade, price and quantity", async () => {
  const { peekFigs, verdictOf } = await import("./parts-derive.ts");
  const row = part({ unit_cost: { usd: 10, qty: 10, withheld: false, withheld_reason: null, validated: true } });
  const confidence = { low_usd: 9, high_usd: 14, point_usd: 10, half_width_pct: 40, method: "measured-residual", validated: true, n_samples: 8 };
  const chosen = { process: "cnc_3axis", material: "6061-T6 Aluminum", quantity: 10, unit_cost_usd: 10, confidence };
  const other = { ...chosen, material: "7075", confidence: { ...confidence, low_usd: 8 } };
  const range = (...estimates: typeof chosen[]) => peekFigs(row, verdictOf(row, null), { result: { estimates } }).find((f) => f.k === "Range");
  assert.deepEqual(range(other, chosen), { k: "Range", v: "$9.00–$14.00", s: "Based on 8 real cost records" });
  assert.equal(range(other), undefined);
  assert.equal(range(chosen, chosen), undefined);
  assert.equal(range({ ...chosen, material: "" }), undefined);
  assert.equal(range({ ...chosen, quantity: 100 }), undefined);
  assert.equal(range({ ...chosen, unit_cost_usd: 15 }), undefined);
  assert.equal(range({ ...chosen, confidence: { ...confidence, high_usd: Infinity } }), undefined);
});

test("peek figures: price, range and machine; withheld stays withheld", async () => {
  const { peekFigs, verdictOf: vo } = await import("./parts-derive.ts");
  const row = part();
  const v = vo(row, { verdict: "makeable_in_house", stale: false, gap: null });
  const d = { result: { estimates: [{ process: "cnc_3axis", material: "6061-T6 Aluminum", quantity: 10, unit_cost_usd: 19.05, confidence: { low_usd: 9.53, high_usd: 28.58, half_width_pct: 50, validated: false, method: "assumption-band" } }], verification: { per_route: { cnc_3axis: { verdict: "makeable_in_house", best_machine: "Haas VF-2" } } } } };
  const f = peekFigs(row, v, d);
  assert.deepEqual(f.map((x) => `${x.k}=${x.v}|${x.s}`), ["Each, at 10=$19.05|Haas VF-2, yours", "Range=$9.53–$28.58|±50% · Assumed range", "Machines=On your machines|3-axis milling · 6061-T6 Aluminum"]);
  const w = part({ unit_cost: { usd: null, qty: 10, withheld: true, withheld_reason: "thin", validated: false } });
  assert.equal(peekFigs(w, vo(w, null), null)[0].v, "Withheld");
  assert.equal(peekFigs(w, vo(w, null), null).length, 2, "no range for a withheld price");
  // me-22: bracket.step, priced as sheet metal outside at 1 ($75.00), and a mill of yours can make it:
  // the drawer says the in-house way and its price, not "Outside" above "On your machines".
  const b = part({ recommended_route: { process: "sheet_metal", material: "304 SS (Sheet)" }, unit_cost: { usd: 75, qty: 1, withheld: false, withheld_reason: null, validated: false } } as never);
  const bd = { result: { estimates: [{ process: "sheet_metal", quantity: 1, unit_cost_usd: 75 }, { process: "cnc_3axis", quantity: 1, unit_cost_usd: 193.01 }], verification: { per_route: { sheet_metal: { verdict: "makeable_outsource_only", best_machine: null }, cnc_3axis: { verdict: "makeable_in_house", best_machine: "Haas VF-2" } } } } };
  const bf = peekFigs(b, vo(b, { verdict: "makeable_in_house", stale: false, gap: null }), bd);
  assert.deepEqual(bf.map((x) => `${x.k}=${x.v}|${x.s}`), ["Each, at 1=$75.00|Outside", "In-house=$193.01|3-axis milling on your Haas VF-2; outside is the pick"]);
  Object.assign(bd.result.estimates[1], { route_complete: false });
  assert.equal(peekFigs(b, v, bd)[1].v, "Not priced");
  Object.assign(d.result.estimates[0], { spec_excluded: true });
  const blocked = peekFigs(row, v, d);
  assert.equal(blocked[0].v, "Withheld");
  assert.equal(blocked.some((fig) => fig.k === "Range"), false);
});

test("ce-19: the list's price is at the part page's quantity, and says when that's the yearly one", () => {
  const uc = { usd: 36.69, qty: 100, currency: "USD", withheld: false, withheld_reason: null, validated: false };
  assert.equal(priceText({ unit_cost: { ...uc, qty_basis: "default", declared_qty: 800 } } as never), "$36.69 at 100");
  assert.equal(priceText({ unit_cost: { ...uc, usd: 25.32, qty: 1000, qty_basis: "declared", declared_qty: 1000 } } as never), "$25.32 at 1,000 a year");
});

test("a part whose check stopped before its price names no process or material (op-23)", () => {
  // A catalog part analysed but never priced: the DFM's own suggestion (a printer, PLA) isn't its route.
  const drafted = part({
    lifecycle_state: "Drafted",
    recommended_route: { process: "fdm", material: "PLA", source: "dfm" },
    unit_cost: null,
    cost_decision: null,
  });
  const v = verdictOf(drafted, null);
  assert.equal(v.label, "Not priced yet");
  assert.doesNotMatch(v.where, /PLA|Filament|printing/i);
  assert.equal(v.where, "Its check stopped before a process and price. Check it again.");
  // A priced part keeps its route.
  assert.match(verdictOf(part(), null).where, / · 6061-T6 Aluminum$/);
});

test("ce-10: a tile whose price predates the org's published rates says so", async () => {
  const { ratesNote } = await import("./parts-derive.ts");
  const uc = { usd: 36.69, qty: 100, withheld: false, withheld_reason: null, validated: false };
  assert.equal(ratesNote({ unit_cost: uc, rates: { priced: 0, current: 1, out_of_date: true, text: "" } } as never), "priced at rates v0; yours are v1");
  assert.equal(ratesNote({ unit_cost: uc, rates: { priced: 1, current: 1, out_of_date: false, text: "" } } as never), null);
  assert.equal(ratesNote({ unit_cost: { ...uc, usd: null }, rates: { priced: 0, current: 1, out_of_date: true, text: "" } } as never), null);
});

test("Home distinguishes calibration eligibility from logging any job", () => {
  const empty = { ...EMPTY, records: [rec()], actuals: 0 };
  const prompt = buildQueue(empty).find(item => item.key === "actuals")!;
  assert.equal(prompt.title, "No costs eligible for calibration");
  assert.doesNotMatch(prompt.meta, /invoice|quote/i);
  const org = { ...empty, actuals: 1 };
  const step = setupSteps(org, {})[3];
  assert.equal(step.meta, "1 eligible cost");
  assert.equal(step.state, "started");
  assert.equal(step.pct, 12.5);
  assert.equal(setupSteps({ ...org, actuals: 8 }, {})[3].state, "done");
  assert.equal(setupSteps({ ...org, actuals: 23 }, {})[3].pct, 100);
  assert(homeFacts(org, null).some(f => f.t === "eligible cost" && f.n === "1"));
});

test("a held approval is history in both Recent and Review", () => {
  const held = rec({ approval_status: "approved", user_disposition_label: "Make", stale_reason: "unverified_calibration", is_stale: true });
  const stale = rec({ approval_status: "approved", id: "R2", mesh_hash: "y".repeat(64), is_stale: true });
  const rows = recentRows([held, stale]);
  assert.equal(rows[0].sub, "Price quarantined · recheck required");
  assert.equal(rows[0].href, "/app/parts/records/R1");
  assert.match(rows[1].sub, /out of date/);
  const review = buildQueue({ ...EMPTY, records: [held, stale] }).find(i => i.key === "review");
  assert.equal(review?.short, "0 approved");
  assert.match(review?.title ?? "", /2 records need attention/);
});

test("a previous approval needs review when rates or the estimate change", () => {
  for (const change of [{ rates: { out_of_date: true } }, { is_stale: true }]) {
    const old = rec({ approval_status: "approved", user_disposition_label: "Keep buying from our supplier", ...change });
    const [recent] = recentRows([old]);
    assert.match(recent.sub, /out of date$/);
    const queue = buildQueue({ ...EMPTY, records: [old] }).find(item => item.key === "review");
    assert.equal(queue?.short, "0 approved");
    assert.equal(queue?.parts[0].href, recent.href);
  }
});
