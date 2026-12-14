import { useState } from "react";
import { Field } from "./components";
import { titleCase } from "./domain";
import { Facts } from "./facts";
import {
  moneyOutput,
  postingHistory,
  readPath,
  rowsAt,
  type DatedFlowGap,
  type DatedCandidateGap,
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
      <h3 id="plan-postings" tabIndex={-1}>
        Order reconciliation
      </h3>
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

export function CashWarning({ gap, route }: { gap?: DatedFlowGap; route?: DatedCandidateGap }) {
  if (!gap && !route) return null;
  return (
    <div className="desk-warning" dir="auto">
      <p>Net present value withheld.</p>
      {route && <p>{route.expected
        ? <>The dated estimate covers <bdi>{route.expected}</bdi>. It cannot price <bdi>{route.actual ?? "a mix of routes"}</bdi>.</>
        : "Choose the route covered by the dated estimate."}</p>}
      {!!gap?.unassigned.length && <p>In the estimate but unassigned · <bdi>{gap.unassigned.join(", ")}</bdi></p>}
      {!!gap?.uncovered.length && <p>Assigned but outside the estimate · <bdi>{gap.uncovered.join(", ")}</bdi></p>}
      <p>Review the route, assigned orders and amounts under Dated cash estimate.</p>
    </div>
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
            {!row.selected && <CashWarning gap={row.dated_flow_gap} route={row.dated_candidate_gap} />}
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
  const source = readPath(plan.inputs, ["spares", "source"]) as Inputs;
  const stock = readPath(plan.inputs, ["spares", "stock"]) as Inputs;
  if (stock.reorder_point === undefined) return null;
  return (
    <>
      <h3>Movement reconciliation</h3>
      <p>
        Source {String(source.id)} · {String(stock.location ?? "location unknown")} · pieces
      </p>
      <ul className="desk-list">
        {(
          [
            ["Distinct movements", sector.movement_count, source.movement_count],
            ["Opening free stock", sector.opening, source.opening_units],
            ["Closing free stock", sector.end_balance, source.closing_units],
          ] as const
        ).map(([label, actual, expected]) => (
          <li key={label} className="desk-spread">
            <b>{label}</b>
            <span>
              {actual ?? "—"} modeled · {String(expected ?? "unknown")} in source
            </span>
          </li>
        ))}
      </ul>
      {sector.reconciled ? (
        <p className="desk-note">Movement controls match this exercise.</p>
      ) : (
        <p className="desk-warning">
          Replenishment and inventory valuations are on hold. Check Source stock totals against the movement
          file, locations, missing dates and duplicate IDs.
        </p>
      )}
      {!!sector.location_conflicts?.length && (
        <p className="desk-warning">
          Wrong or unknown location · {sector.location_conflicts.join(", ")}. Check each movement against the
          stock location.
        </p>
      )}
      <details className="desk-fold">
        <summary>Inspect movement IDs and holds</summary>
        <ul className="desk-list">
          {rowsAt(plan.inputs, ["spares", "movements"]).map((movement, i) => (
            <li key={i}>
              <b dir="auto">
                {String(movement.id)} · day {String(movement.day)}
              </b>
              <p>
                {titleCase(String(movement.kind ?? "movement"))} · {String(movement.quantity)} pieces
                {movement.consumes ? " against " + movement.consumes : ""}
                {movement.reverses ? " reversing " + movement.reverses : ""}
              </p>
            </li>
          ))}
        </ul>
        <p>
          Exact repeats count once. An issue against a reservation uses held pieces without a second
          deduction.
        </p>
      </details>
      <h3>Replenishment scenarios</h3>
      <p>
        Each lead time is a separate scenario. Count confirmed receipts and withdrawals through arrival before
        restoring the higher of the reorder point and the service floor. The minimum lot is{" "}
        {stock.minimum_lot === 1 || stock.minimum_lot == null
          ? "1 piece"
          : String(stock.minimum_lot) + " pieces"}
        .
      </p>
      {options.length ? (
        <ul className="desk-list">
          {options.map((row, i) => (
            <li key={i}>
              <b>
                {String(row.assumed_lead_days)} {row.assumed_lead_days === 1 ? "day" : "days"} in transit ·
                arrival day {String(row.day)}
              </b>
              {row.quantity == null ? (
                <p>Beyond the inventory horizon. Quantity unknown.</p>
              ) : row.balance_at_receipt === undefined ? (
                <p>Run this older forecast again to check the stock at arrival.</p>
              ) : (
                <>
                  <p>
                    Trigger day {String(row.trigger_day)} · Target {String(row.target)} · Projected balance{" "}
                    {String(row.balance_at_receipt)}
                  </p>
                  <p>
                    {row.quantity === 0
                      ? "No lot needed"
                      : String(row.quantity) +
                        (row.quantity === 1 ? " piece" : " pieces") +
                        " in this lot"}{" "}
                    · {String(row.after_receipt)} after receipt
                  </p>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p>
          {sector.reconciled
            ? "Check the trigger, planning scope and lead times. No lot was calculated."
            : "No quantity calculated from unsettled movements."}
        </p>
      )}
      {Object.entries(sector.open_reservations ?? {}).map(([id, count]) => (
        <p key={id}>
          Reservation <b dir="auto">{id}</b> · {count} {count === 1 ? "piece" : "pieces"} still held
        </p>
      ))}
      {sector.reconciled && sector.carrying_basis === "owned-stock-v1" && (
        sector.carrying_hold ? (
          <p className="desk-warning">Carrying cost unavailable. {sector.carrying_hold}</p>
        ) : sector.carrying_piece_days != null ? (
          <p className="desk-note">
            Carrying cost uses {sector.carrying_piece_days.toLocaleString("en-US")} piece-days.
            One piece held for one day counts once, even when reserved or quarantined.
            {sector.end_owned != null && <> {sector.end_owned} {sector.end_owned === 1 ? "piece remains" : "pieces remain"} on hand.</>}
          </p>
        ) : null
      )}
      {sector.downtime_hold && <p className="desk-warning">{sector.downtime_hold}</p>}
      <Facts
        values={{
          carrying: amount("carrying_cents"),
          expedited_freight: amount("expedite_cents"),
          downtime: amount("downtime_cents"),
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
