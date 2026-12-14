import type { ReactNode } from "react";
import { titleCase } from "./domain";
import { displayValue, Facts } from "./facts";
import { labels, type Source } from "./import-model";
import { moneyOutput, readPath, type Inputs, type Saved, type Simulation } from "./simulation";

function Breakdown({
  title,
  amount,
  summary,
  children,
}: {
  title: string;
  amount: string;
  summary: string;
  children: ReactNode;
}) {
  return (
    <details className="desk-fold plan-drill" data-total={title}>
      <summary>
        <span>{title}</span> <strong>{amount}</strong>
        <small>{summary}</small>
      </summary>
      {children}
    </details>
  );
}

export function ReviewTrail({ plan }: { plan: Simulation }) {
  const reviews = "reviews" in plan ? (plan as Saved).reviews : [];
  const evidence = plan.evidence;
  return (
    <>
      <h3>Evidence for this version</h3>
      <p>
        Planning assumptions remain synthetic. A linked record confirms the source only. It does not
        authenticate entered amounts.
      </p>
      <ul className="desk-list">
        {evidence?.sources.map((row) => (
          <li key={row.snapshot_hash}>
            <b>
              {labels[row.source as Source] ?? titleCase(row.source)} ·{" "}
              {row.held ? "On hold" : row.current ? "Current" : "Out of date"}
            </b>
            {row.mapping_version && (
              <p>
                Mapping {row.mapping_version} · Linked rows {row.linked_rows} · Dependencies{" "}
                {row.dependency_rows}
                {!!row.deviations && <> · Deviations {row.deviations}</>}
              </p>
            )}
            {!!row.purchasing?.length && (
              <p>
                These quantities come from the linked order lines. The scenario uses its own assumptions until
                a buyer reconciles them.
              </p>
            )}
            {row.purchasing?.map((order) => (
              <p key={order.unit}>
                {order.received} {order.unit} received after reversals · {order.outstanding} outstanding ·{" "}
                {order.cancelled} cancelled · Order lines {order.order_lines}
                {order.invoiced_units && (
                  <>
                    {" "}
                    · {order.invoiced_units} invoiced · {order.pending_receipt_units} awaiting receipt
                  </>
                )}
              </p>
            ))}
            <div className="desk-source">
              Snapshot <code>{row.snapshot_hash}</code>
            </div>
          </li>
        ))}
        {evidence?.receipts.map((row) => (
          <li key={row.id}>
            <b>
              {titleCase(row.source)} · {row.id}
            </b>
            <p>
              {row.site} · Rev {row.revision} · {row.process} · {row.quantity} {row.unit} · Valid through{" "}
              {row.valid_until}
            </p>
            <div className="desk-source">
              Scope <code>{row.scope_sha256}</code>
            </div>
          </li>
        ))}
      </ul>
      {!evidence?.receipts.length && !evidence?.sources.length && (
        <p>No current evidence linked to this result.</p>
      )}
      {reviews.length === 0 ? (
        <p>No independent scenario reviewer recorded on this result.</p>
      ) : (
        reviews.map((row) => (
          <p key={row.role}>
            {titleCase(row.role)} · Member {row.reviewer} · {row.decision} ·{" "}
            {row.current ? "Current" : "Out of date"} · {row.reason}
          </p>
        ))
      )}
      <div className="desk-source">
        Input <code>{plan.input_sha256}</code>
      </div>
    </>
  );
}

export function Finance({ plan }: { plan: Simulation }) {
  const r = plan.report.portfolio;
  const f = r.finance;
  const stock = plan.report.sector.finance;
  const ledger = (readPath(plan.inputs, ["portfolio", "ledger"]) ?? {}) as Inputs;
  const suppliers = f?.suppliers ?? [];
  const orders = f?.orders ?? [];
  const selected = orders.filter((row) => !row.reason);
  const amount = (value: unknown, currency?: string | null) =>
    currency ? moneyOutput(value, currency) : "—";
  const shares = r.exposure?.parent?.spend;
  return (
    <>
      <h3>Finance overview</h3>
      <p>
        Open a figure to inspect its source. Each comparison stands alone. A dash means more evidence is
        needed.
      </p>
      <Breakdown
        title="Addressable spend"
        amount={amount(f?.addressable_cents, f?.currency)}
        summary={
          suppliers.length
            ? suppliers.filter((row) => !row.reason).length +
              " of " +
              suppliers.length +
              " supplier records comparable"
            : "No spend register"
        }
      >
        <p>Each amount needs a distinct source line and a price in the same currency. For one invoice with two lines, include the line number in each reference.</p>
        <ul className="desk-list">
          {suppliers.map((row) => (
            <li key={row.id}>
              <b>
                {row.id} · {row.site}
              </b>{" "}
              · {amount(row.amount_cents, row.currency)}
              <p>
                {row.reference ?? "No reference"} · {row.reason ?? "Included"}
              </p>
            </li>
          ))}
        </ul>
      </Breakdown>
      <Breakdown
        title="Qualified opportunities"
        amount={amount(f?.opportunity_cents, f?.cash_currency)}
        summary={selected.length + " of " + (f?.order_count ?? 0) + " orders in the annual scenario"}
      >
        <p>
          Only simulated qualifications count. One route per order and scheduled job can contribute. Annual
          operating costs appear under capital alternatives.
        </p>
        <ul className="desk-list">
          {orders.map((row, i) => (
            <li key={i}>
              <b>
                {row.id} · {row.candidate ?? "No candidate"}
              </b>{" "}
              · {amount(row.amount_cents, f?.cash_currency)}
              <p>
                Job {row.job ?? "unknown"} · {row.reason ?? "Included once"}
              </p>
            </li>
          ))}
        </ul>
      </Breakdown>
      <Breakdown
        title="Realized savings"
        amount={amount(r.realized_cents, r.currency)}
        summary={"No verified posting · " + (r.period ?? "Period unknown")}
      >
        <p>
          This scenario cannot record savings. The reconciliation below is a modeled difference for accepted
          units.
        </p>
        {r.ledger_hold && <p>Check the flagged items under order reconciliation.</p>}
        <Facts
          values={{
            baseline_record: ledger.baseline_ref,
            frozen_day: ledger.baseline_day,
            decision_day: ledger.action_day,
            per_unit: amount(ledger.baseline_each, r.currency),
            received: ledger.units,
            returned: ledger.returned,
            accepted: r.accepted,
            invoice: amount(ledger.invoice_cents, r.currency),
            setup: amount(ledger.setup_cents, r.currency),
            credit: amount(ledger.credit_cents, r.currency),
            after_charges: amount(r.actual_cents, r.currency),
            modeled_difference: amount(r.simulated_benefit_cents, r.currency),
          }}
        />
        {!!Object.keys(r.allocated_cents ?? {}).length && (
          <details className="desk-fold">
            <summary>Shared charges by order</summary>
            <p>
              Each order takes its weighted share. Remaining minor units go to the largest remainders first.
            </p>
            <Facts
              values={Object.fromEntries(
                Object.entries(r.allocated_cents ?? {}).map(([k, v]) => [k, amount(v, r.currency)]),
              )}
            />
          </details>
        )}
        <ReviewTrail plan={plan} />
      </Breakdown>
      <Breakdown
        title="Inventory at risk"
        amount={amount(stock?.inventory_exposure_cents, stock?.currency)}
        summary={stock ? stock.peak_gap + " pieces at the largest shortfall" : "No eligible stock record"}
      >
        <p>Peak shortage × unit value. A later receipt does not erase the earlier shortfall.</p>
        {stock && (
          <Facts
            values={{
              unit_value: amount(
                readPath(plan.inputs, ["spares", "stock", "unit_value_cents"]),
                stock.currency,
              ),
              source: readPath(plan.inputs, ["spares", "source", "id"]),
              first_shortage_day: readPath(plan.report.sector, ["first_shortage"]),
              carrying: amount(readPath(plan.report.sector, ["carrying_cents"]), stock.currency),
              expedite: amount(readPath(plan.report.sector, ["expedite_cents"]), stock.currency),
              downtime: amount(readPath(plan.report.sector, ["downtime_cents"]), stock.currency),
            }}
          />
        )}
      </Breakdown>
      <Breakdown
        title="Supplier concentration"
        amount={shares?.hhi == null ? "—" : String(shares.hhi)}
        summary={"Legal parents · " + amount(shares?.denominator, f?.currency) + " spend basis"}
      >
        <p>
          Parent shares are squared and added. An unknown currency or missing parent prevents a complete
          score.
        </p>
        <Facts values={{ share_by_parent: shares?.shares, unknown_rows: shares?.unknown_rows }} />
      </Breakdown>
      <Breakdown
        title="Documented local spend"
        amount={amount(stock?.documented_local_cents, stock?.currency)}
        summary={
          stock
            ? "Of " + amount(stock.total_cents, stock.currency) + " declared spend"
            : "No origin records for this scenario"
        }
      >
        <p dir="auto">
          Each local amount needs its own source line. Repeated and expired references are excluded.
          This simulation produces no official local content score.
        </p>
        <ul className="desk-list">
          {stock?.origins.map((row, i) => (
            <li key={i}>
              <b dir="auto">
                {displayValue(row.origin)} · <bdi dir="ltr">{amount(row.amount, stock.currency)}</bdi>
              </b>
              <p dir="auto">
                <bdi>{row.reference ?? "No origin record"}</bdi> · {row.reason ?? "Included"}
                {row.valid_through != null && <> · Valid through day {row.valid_through}</>}
              </p>
            </li>
          ))}
        </ul>
        {stock && <p dir="auto">Excluded or unattributed · {amount(stock.excluded_origin_cents, stock.currency)}</p>}
      </Breakdown>
    </>
  );
}
