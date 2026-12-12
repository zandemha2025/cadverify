import { useState } from "react";
import { Field } from "./components";
import { titleCase } from "./domain";
import { Facts } from "./facts";
import {
  moneyOutput,
  postingHistory,
  readPath,
  rowsAt,
  type EditField,
  type Simulation,
  type Inputs,
} from "./simulation";

function PostingHistory({ plan }: { plan: Simulation }) {
  const trace = plan.posting_trace;
  if (!trace) return null;
  return (
    <details className="desk-fold">
      <summary>
        Posting changes · v{trace.from_version} to v{trace.to_version}
      </summary>
      <p>
        Saved by member {trace.actor_id}. Open the previous version to compare period totals and common
        charges.
      </p>
      <ul className="desk-list">
        {postingHistory(plan.inputs, trace.changes).map((row) => (
          <li key={row.order + "/" + row.field}>
            <b>
              {row.order} · {titleCase(row.field)}
            </b>
            {row.field === "ambiguous" ? (
              <p>Conflicting lines. Compare both versions before attributing a correction.</p>
            ) : (
              <p dir="auto">
                {row.before ?? "Absent"} → {row.after ?? "Absent"}
              </p>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function OrderReconciliation({ plan, edit }: { plan: Simulation; edit?: EditField }) {
  const report = plan.report.portfolio;
  const rows = report.order_ledger ?? [];
  const ledger = readPath(plan.inputs, ["portfolio", "ledger"]) as Inputs | undefined;
  const weights = ledger?.allocation as Record<string, number> | undefined;
  const totalWeight = Object.values(weights ?? {}).reduce((a, b) => a + b, 0);
  const totalShared = Object.values(report.allocated_cents ?? {}).reduce((a, b) => a + b, 0);
  const indices = new Map<string, number>();
  rowsAt(ledger, ["lines"]).forEach((row, i) => {
    if (typeof row.order === "string" && !indices.has(row.order)) indices.set(row.order, i);
  });
  const [query, search] = useState("");
  const [flagged, filter] = useState(false);
  const matches = rows.filter(
    (r) =>
      (!flagged || !!r.reason) &&
      [r.order, r.reference].some((v) => v.toLowerCase().includes(query.toLowerCase().trim())),
  );
  const amount = (value: unknown) => (report.currency ? moneyOutput(value, report.currency) : "—");
  return (
    <>
      <h3>Order reconciliation</h3>
      <PostingHistory plan={plan} />
      {report.ledger_hold && <p className="desk-warning">{report.ledger_hold}</p>}
      {!rows.length ? (
        <p>No order-level postings matched. The aggregate is an unverified scenario.</p>
      ) : (
        <>
          <p>
            {report.matched_postings
              ? "Posting controls match for this exercise."
              : "Check each posted order."}{" "}
            A variance is calculated cost less posted cost. An order can differ by at most one minor unit.
          </p>
          {rows.length > 4 && (
            <>
              <Field label="Find order or posting">
                <input type="search" value={query} onChange={(e) => search(e.target.value)} />
              </Field>
              <label className="desk-check">
                <input type="checkbox" checked={flagged} onChange={(e) => filter(e.target.checked)} />
                Only flagged orders
              </label>
              <p aria-live="polite">
                {matches.length} of {rows.length} postings
              </p>
              {!matches.length && (
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => {
                    filter(false);
                    search("");
                  }}
                >
                  Show all postings
                </button>
              )}
            </>
          )}
          <ul className="desk-list">
            {matches.map((row) => (
              <li key={row.order}>
                <div className="desk-spread">
                  <b>
                    {row.order} · {row.reference}
                  </b>
                  <span>{row.accepted} accepted</span>
                </div>
                <p>
                  Calculated {amount(row.actual_cents)} · Posted {moneyOutput(row.posted_cents, row.currency)}{" "}
                  · Variance {row.currency === report.currency ? amount(row.variance_cents) : "—"}
                </p>
                {row.reason && <p className="desk-warning">{row.reason}</p>}
                {edit && indices.has(row.order) && (
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() =>
                      edit(["portfolio", "ledger", "lines", indices.get(row.order)!, "reference"])
                    }
                  >
                    Edit {row.order}
                  </button>
                )}
                <details className="desk-fold">
                  <summary>How {row.order} was calculated</summary>
                  <p>
                    Baseline {String(ledger?.baseline_ref)} · day {String(ledger?.baseline_day)} before action
                    on day {String(ledger?.action_day)} · {String(ledger?.terms)}
                  </p>
                  <p>
                    Shared charges {amount(totalShared)} · weight {weights?.[row.order]} of {totalWeight}.
                    Leftover cents go to the largest fractional shares, then by order ID.
                  </p>
                  {report.matched_postings && typeof ledger?.baseline_each === "number" && (
                    <p className="desk-note">
                      {row.accepted} × {amount(ledger.baseline_each)} ={" "}
                      {amount(row.accepted * ledger.baseline_each)} baseline. Less {amount(row.actual_cents)}{" "}
                      calculated cost gives {amount(row.difference_cents)} modeled difference. Realized
                      savings remain unverified.
                    </p>
                  )}
                  <Facts
                    values={{
                      period: row.period,
                      terms: row.terms,
                      receipt: row.units,
                      returns: row.returned,
                      invoice: moneyOutput(row.invoice_cents, row.currency),
                      credit: moneyOutput(row.credit_cents, row.currency),
                      shared_cost: amount(row.shared_cents),
                      modeled_difference: report.matched_postings ? amount(row.difference_cents) : "—",
                    }}
                  />
                </details>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

export function InvestmentCases({ plan }: { plan: Simulation }) {
  const report = plan.report.portfolio;
  const rows = report.capital_options ?? [];
  const currency = report.finance?.cash_currency;
  const amount = (value: unknown) => (currency ? moneyOutput(value, currency) : "—");
  if (!rows.length) return null;
  const rate = readPath(plan.inputs, ["portfolio", "cash", "discount_bps"]);
  return (
    <>
      <p>
        Only one alternative contributes to the overview. The comparison uses the same scheduled demand and{" "}
        {typeof rate === "number" ? rate / 100 + "% discount per year" : "no discount rate"}.
      </p>
      <ul className="desk-list">
        {rows.map((row) => (
          <li key={row.id}>
            <div className="desk-spread">
              <b>
                {titleCase(row.kind ?? row.id)} · {row.id}
              </b>
              <span>{row.selected ? "Selected" : "Alternative"}</span>
            </div>
            <p>
              {row.orders.length} {row.orders.length === 1 ? "order" : "orders"} · Net{" "}
              {amount(row.annual_net_cents)} a year ·{" "}
              {row.payback_status === "none"
                ? "No payback"
                : row.payback_years == null
                  ? "Payback unknown"
                  : row.payback_years.toFixed(2) + " years to payback"}
            </p>
            {!row.qualified_in_scenario && <p className="desk-warning">Qualification missing or late.</p>}
            <details className="desk-fold">
              <summary>Cash flow · {row.id}</summary>
              <Facts
                values={{
                  orders: row.orders,
                  unassigned: row.unassigned_orders,
                  gross: amount(row.annual_gross_cents),
                  annual_cost: amount(row.annual_outlay_cents),
                  initial_cost: amount(row.initial_cents),
                  net_present_value: amount(row.npv_cents),
                }}
              />
              {row.discounted_schedule.map((f, i) => (
                <p key={i}>
                  Day {f.day} · {amount(f.cents)}
                </p>
              ))}
            </details>
          </li>
        ))}
      </ul>
    </>
  );
}

export function Replenishment({ plan }: { plan: Simulation }) {
  const sector = plan.report.sector;
  const currency = String(readPath(plan.inputs, ["spares", "cost", "currency"]));
  const amount = (name: string) => moneyOutput(readPath(sector, [name]), currency);
  const options = rowsAt(sector, ["replenishment_scenarios"]);
  if (readPath(plan.inputs, ["spares", "stock", "reorder_point"]) === undefined) return null;
  return (
    <>
      <h3>Replenishment scenarios</h3>
      <p>
        Each row applies a separate lead-time assumption. These estimates do not place orders or change stock
        policy.
      </p>
      {options.length ? (
        <ul className="desk-list">
          {options.map((row, i) => (
            <li key={i}>
              {String(row.assumed_lead_days)} days in transit · {String(row.quantity)} pieces due day{" "}
              {String(row.day)}
            </li>
          ))}
        </ul>
      ) : (
        <p>No reorder trigger with reconciled movements.</p>
      )}
      <Facts
        values={{
          carrying: amount("carrying_cents"),
          expedited_freight: amount("expedite_cents"),
          downtime: amount("downtime_cents"),
          remaining_reservations: readPath(sector, ["open_reservations"]),
          service_test: readPath(plan.inputs, ["spares", "stock", "service_test"]),
          owner_reference: readPath(plan.inputs, ["spares", "stock", "owner_review"]),
        }}
      />
      <p>
        On-demand supply requires a qualified alternative, a passing service test and the owner’s sign-off.
        Scenario entries cannot authorize that change.
      </p>
    </>
  );
}
