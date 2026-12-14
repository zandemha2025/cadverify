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
