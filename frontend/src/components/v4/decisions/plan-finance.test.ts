import test from "node:test";
import assert from "node:assert/strict";
import { exercises, moneyFields } from "./plan-exercises.ts";
import { editableConfirmations, financeView, readPath, type Simulation } from "./simulation.ts";

function earlier() {
  const cash = { annual_net_cents: 20000, initial_cents: 60000, payback_years: 3, npv_cents: 20000,
    payback_status: "scenario", discounted_schedule: [{ day: 365, cents: 20000 }] };
  return {
    inputs: { portfolio: {
      cash: { candidates: [{ id: "press", annual_extras: { staffing: 30000 } }, { id: "contract" }] },
      suppliers: [{ id: "A", spend: 6000 }, { id: "B", spend: 4000 }],
    } },
    report: {
      status: "review",
      portfolio: {
        ...cash, capital_options: [{ id: "press", ...cash }],
        exposure: { parent: {
          spend: { denominator: 10000, hhi: 0.52, top: 0.6, shares: { A: 0.6, B: 0.4 } },
          capacity: { denominator: 12, shares: { A: 1 } },
        } },
        parent_hhi: 0.52,
      },
      metrics: [
        { label: "Simple payback", value: "3" },
        { label: "Parent concentration", value: "0.52", denominator: "10000 spend units" },
        { label: "Jobs placed", value: "2" },
      ],
    },
  };
}

test("missing currency and route corrections are available without rewriting stored inputs", () => {
  const saved = earlier();
  const draft = editableConfirmations(saved.inputs);
  const fields = new Map<string, string>();
  const add = (path: (string | number)[], label: string) => {
    if (readPath(draft, path) !== undefined) fields.set(path.join("."), label);
  };
  exercises(draft, () => add);
  moneyFields(draft, add);
  for (const path of [
    "finance_currency", "cash.selected", "cash.candidates.0.kind", "cash.candidates.1.kind",
    "cash.candidates.0.annual_extras.staffing", "cash.candidates.0.initial_extras.purchase",
    "cash.candidates.1.annual_extras.maintenance", "suppliers.0.currency",
  ]) assert.ok(fields.has("portfolio." + path), path);
  assert.match(fields.get("portfolio.suppliers.0.spend")!, /currency unknown/i);
  assert.equal(readPath(draft, ["portfolio", "cash", "candidates", 0, "annual_extras", "staffing"]), 30000);
  assert.equal(readPath(draft, ["portfolio", "cash", "candidates", 0, "initial_extras", "purchase"]), null);
  assert.deepEqual(saved, earlier());
});

test("a historical unsupported figure is hidden from comparisons, measurements and sources", () => {
  const saved = earlier();
  const visible = financeView(saved as unknown as Simulation).report;
  assert.equal(visible.status, "hold");
  assert.deepEqual(visible.metrics.map((m) => m.value), [null, null, "2"]);
  assert.equal(visible.metrics[1].denominator, null);
  const p = visible.portfolio;
  for (const row of [p, ...p.capital_options!]) {
    assert.equal(row.payback_years, null);
    assert.equal(row.initial_cents, null);
    assert.equal(row.npv_cents, null);
    assert.deepEqual(row.discounted_schedule, []);
  }
  assert.equal(p.parent_hhi, null);
  assert.deepEqual(p.exposure.parent.spend.shares, {});
  assert.equal(p.exposure.parent.capacity.denominator, 12);
  assert.deepEqual(saved, earlier());
});

test("currency and route holds are independent and never hide a complete comparison", () => {
  const { inputs, report } = earlier();
  const result = { inputs, report } as unknown as Simulation;
  Object.assign(report.portfolio, { finance: {
    currency: "SAR", cash_currency: "SAR", opportunity_cents: 30000, orders: [],
  } });
  Object.assign(inputs.portfolio, { finance_currency: "SAR" });
  for (const row of inputs.portfolio.suppliers) Object.assign(row, { currency: "SAR" });
  const pending = financeView(result).report.portfolio;
  assert.equal(pending.parent_hhi, 0.52);
  assert.equal(pending.finance?.opportunity_cents, null);
  assert.equal(pending.payback_years, null);
  for (const row of inputs.portfolio.cash.candidates) Object.assign(row, { kind: "acquisition" });
  assert.equal(financeView(result), result);
  result.report.portfolio.finance!.cash_currency = null;
  const missing = financeView(result).report.portfolio;
  assert.equal(missing.payback_years, null);
  assert.equal(missing.exposure.parent.spend.hhi, 0.52);
});

test("older carrying estimates need an owned-stock basis, including a zero estimate", () => {
  for (const cents of [0, 1500]) {
    const sector = { carrying_cents: cents };
    const saved = { sector: "spares", inputs: {}, report: {
      status: "review", portfolio: {}, metrics: [], sector,
    } } as unknown as Simulation;
    const view = financeView(saved);
    assert.equal(view.report.status, "hold");
    assert.equal(view.report.sector.carrying_cents, null);
    assert.match(view.report.sector.carrying_hold!, /owned stock/);
    assert.deepEqual(sector, { carrying_cents: cents });
    Object.assign(sector, { carrying_basis: "owned-stock-v1" });
    assert.equal(financeView(saved), saved);
  }
});

test("quantity checks and older summaries without finance pass through unchanged", () => {
  for (const portfolio of [null, undefined, {}]) {
    const saved = { sector: "spares", inputs: {}, report: { portfolio } } as unknown as Simulation;
    assert.equal(financeView(saved), saved);
  }
});

function earlierForecast() {
  const row = { annual_net_cents: 1500, npv_cents: 1440, discounted_schedule: [{ day: 365, cents: 1500 }] };
  const other = { id: "other", ...row, annual_net_cents: -2100 };
  return {
    inputs: { portfolio: { cash: {
      selected: "press", candidates: [{ id: "press" }, { id: "other" }], flows: [{ day: 365, cents: 1500 }],
    } } },
    report: { status: "review", metrics: [], portfolio: {
      ...row, finance: { cash_currency: "USD" }, capital_options: [{ id: "press", ...row }, other],
    } },
  } as unknown as Simulation;
}

test("a dated estimate needs its own route even when the same jobs fit both options", () => {
  const plan = earlierForecast();
  const draft = editableConfirmations(plan.inputs);
  const path = ["portfolio", "cash", "flow_candidate"];
  assert.equal(readPath(draft, path), null);
  assert.equal(readPath(plan.inputs, path), undefined);
  const fields: string[][] = [];
  exercises(draft, () => (item, label, kind, optional, choices) => {
    if (item.join(".") !== path.join(".")) return;
    assert.equal(label, "Route covered by this estimate");
    assert.equal(kind, "choice");
    assert.equal(optional, true);
    fields.push(choices ?? []);
  });
  assert.deepEqual(fields, [["press", "other"]]);
  const cash = readPath(plan.inputs, ["portfolio", "cash"]) as Record<string, unknown>;
  cash.flow_candidate = "other";
  assert.equal(readPath(editableConfirmations(plan.inputs), path), "other");
  delete cash.flow_candidate;
  delete cash.flows;
  assert.equal(readPath(editableConfirmations(plan.inputs), path), undefined);
});

test("an earlier comparison cannot display a dated value copied across alternatives", () => {
  const plan = earlierForecast();
  const view = financeView(plan);
  const p = view.report.portfolio;
  assert.equal(view.report.status, "hold");
  for (const row of [p, ...p.capital_options!]) {
    assert.equal(row.npv_cents, null);
    assert.deepEqual(row.discounted_schedule, []);
    assert.equal(row.dated_candidate_gap?.expected, null);
  }
  assert.equal(p.annual_net_cents, 1500);
  assert.equal(p.capital_options![1].annual_net_cents, -2100);
  assert.equal(p.capital_options![1].dated_candidate_gap?.actual, "other");
  assert.deepEqual(plan, earlierForecast());
  assert.equal(financeView(view), view);
  const cash = readPath(plan.inputs, ["portfolio", "cash"]) as Record<string, unknown>;
  // New reports attach a forecast to a route. The server checks each row.
  Object.assign(cash, { flow_candidate: "press" });
  Object.assign(plan.report.portfolio.capital_options![1], {
    npv_cents: null, discounted_schedule: [], dated_candidate_gap: { expected: "press", actual: "other" },
  });
  assert.equal(financeView(plan), plan);
});

test("an earlier double credit needs fresh origin lines and leaves the saved report unchanged", () => {
  const lines = [
    { amount: 3000, reference: "A-01", origin: "local", reason: null },
    { amount: 3000, reference: "A-01", origin: "local", reason: null },
    { amount: 4000, reason: "Origin unknown." },
  ];
  const old = { sector: "spares", inputs: { spares: { content: { rows: lines } } },
    report: { status: "review", portfolio: {}, sector: {
      local_cents: 6000, finance: { documented_local_cents: 6000, excluded_origin_cents: 4000, origins: lines },
    } },
  } as unknown as Simulation;
  const original = structuredClone(old);
  const view = financeView(old);
  assert.equal(view.report.status, "hold");
  const credit = view.report.sector.finance!;
  assert.equal(credit.documented_local_cents, null);
  assert.equal(credit.excluded_origin_cents, null);
  assert.equal(credit.origins.filter(row => row.reason?.includes("Repeated origin")).length, 2);
  assert.equal(credit.origins[2].reason, "Origin unknown.");
  assert.equal(financeView(view), view);
  const draft = editableConfirmations(old.inputs);
  assert.equal(readPath(draft, ["spares", "content", "rows", 2, "reference"]), null);
  assert.equal(readPath(draft, ["spares", "content", "rows", 2, "origin"]), "unknown");
  assert.equal(readPath(draft, ["spares", "content", "rows", 0, "valid_through"]), null);
  assert.deepEqual(old, original);
  lines[1].reference = "A-02";
  assert.equal(financeView(old), old);
});

test("a repeated spend line hides the old total and its shares while keeping the distinct rows", () => {
  const prior = earlier();
  const lines = prior.inputs.portfolio.suppliers.map(row => ({
    id: row.id, site: row.id, amount_cents: row.spend, currency: "USD", reason: null, reference: "Bill 1",
  }));
  Object.assign(prior.report.portfolio, { finance: { currency: "USD", addressable_cents: 10000, suppliers: lines } });
  const original = structuredClone(prior);
  const visible = financeView(prior as unknown as Simulation).report;
  const p = visible.portfolio;
  assert.equal(visible.status, "hold");
  assert.equal(p.finance?.addressable_cents, null);
  assert.deepEqual(p.finance?.suppliers.map(row => row.amount_cents), [6000, 4000]);
  assert.ok(p.finance?.suppliers.every(row => row.reason?.includes("reference")));
  assert.equal(p.parent_hhi, null);
  assert.equal(p.exposure.parent.spend.denominator, null);
  assert.equal(p.exposure.parent.capacity.denominator, 12);
  assert.match(visible.metrics[1].reason ?? "", /reference/);
  assert.equal(visible.metrics[1].value, null);
  assert.deepEqual(prior, original);
  lines[1].reference = "Bill 1 line 2";
  const restored = financeView(prior as unknown as Simulation).report.portfolio;
  assert.equal(restored.finance?.addressable_cents, 10000);
  assert.equal(restored.parent_hhi, 0.52);
});
