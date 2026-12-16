"use client";

import { useState } from "react";
import { CashWarning, OrderReconciliation, InvestmentCases, Replenishment } from "./plan-portfolio";
import { Disruption } from "./plan-disruption";
import { IndustrialScope, SupplyTerms, TrialPrice } from "./plan-industrial";
import { MaterialReview } from "./plan-material";
import { orderTarget, planMetric } from "./plan-target";
import { Finance, ReviewTrail } from "./plan-finance";
import { Capacity } from "./plan-resources";
import { Badge, Field } from "./components";
import { displayValue, Facts, SourceData } from "./facts";
import { titleCase } from "./domain";
import {
  describeImpact,
  financeView,
  fixtureChecks,
  inspectionComparisons,
  invoiceComparison,
  calendarSlots,
  calendarWeeks,
  type Inputs,
  type EditField,
  type PlanReport,
  moneyOutput,
  readPath,
  rowsAt,
  shiftCalendar,
  stationGaps,
  type CalendarResult,
  type Metric,
  type Simulation,
} from "./simulation";

function MetricList({ rows, report, prior }: { rows: Metric[]; report: PlanReport; prior?: PlanReport }) {
  return (
    <dl className="plan-metrics">
      {rows.map((m) => {
        const old = prior?.metrics.find((r) => r.label === m.label && r.unit === m.unit);
        const current = planMetric(m, report.sector.options);
        const previous = old && planMetric(old, prior?.sector.options);
        return (
          <div key={m.label} data-metric={m.label} dir="auto">
            <dt>{current.label}</dt>
            <dd>
              <strong dir="ltr">{current.amount}</strong>
              {previous && previous.label === current.label && previous.amount !== current.amount && (
                <small>Previously <bdi dir="ltr">{previous.amount}</bdi></small>
              )}
              {m.reason && <p dir="auto">{m.reason}</p>}
              <small>
                {current.source} · <bdi>{m.scope}</bdi>
                {m.denominator && <> · <bdi>{m.denominator}</bdi></>}
              </small>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function Stock({ plan }: { plan: Simulation }) {
  const { sector: r } = plan.report;
  const rows = r.timeline ?? [];
  const calendar = readPath(plan.inputs, ["spares", "calendar"]) as Inputs | undefined;
  const gaps = stationGaps(r);
  const setup = calendar?.setup_min;
  const checks = inspectionComparisons(plan.inputs, r);
  const max = Math.max(1, ...rows.map((m) => Math.abs(m.balance)));
  return (
    <>
      <IndustrialScope plan={plan} />
      {!!checks.length && (
        <section aria-label="Lot measurements">
          <h3>Lot measurements</h3>
          <p>Each reported value is compared with the specified range. Units remain as entered.</p>
          <ul className="desk-list">
            {checks.map((check) => (
              <li key={check.id}>
                <div className="desk-spread">
                  <b dir="auto">{titleCase(check.id)}</b>
                  <span
                    className="desk-badge"
                    data-state={check.status === "matched" && r.lot_reviewed ? "ready" : "hold"}
                  >
                    {titleCase(check.status)}
                  </span>
                </div>
                <Facts
                  values={{
                    measured: check.observed,
                    required_range: check.required,
                    required_method: check.method,
                    reported_method: check.observedMethod,
                    specification: check.specification,
                    reported_specification: check.observedSpecification,
                    reference: check.reference,
                    reviewer: check.reviewer,
                    review_day: check.day,
                  }}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
      <h3>Stock movements</h3>
      <p>Day zero starts the plan. A negative balance marks uncovered demand.</p>
      <ol className="desk-list plan-stock">
        {rows.map((x, i) => (
          <li key={x.day + "-" + i}>
            <span>Day {x.day}</span>
            <span className="plan-scale" aria-hidden="true">
              <i data-low={x.balance < 0} style={{ width: (Math.abs(x.balance) * 50) / max + "%" }} />
            </span>
            <b>{x.balance} left</b>
            <span>
              {x.gap > 0
                ? x.gap + " short"
                : i === 0
                  ? "Opening"
                  : (x.change > 0 ? "+" : "") + x.change + " change"}
            </span>
          </li>
        ))}
      </ol>
      <Replenishment plan={plan} />
      <h3>Which facilities qualify in this simulation?</h3>
      <p dir="ltr">
        Commodity <bdi>{displayValue(readPath(plan.inputs, ["spares", "commodity"]))}</bdi> · Review day{" "}
        {displayValue(readPath(plan.inputs, ["spares", "review_day"]))}
      </p>
      <ul className="desk-list">
        {Object.entries(r.plant_holds ?? {}).map(([site, reason]) => (
          <li key={site} className="desk-spread">
            <b dir="ltr">Site <bdi>{site}</bdi></b>
            <span>{titleCase(reason)}</span>
            <Badge status="hold" />
          </li>
        ))}
        {r.eligible_plants?.map((site) => (
          <li className="desk-spread" key={site}>
            <b dir="ltr">Site <bdi>{site}</bdi></b>
            <span>In scope for the trial</span>
          </li>
        ))}
      </ul>
      {calendar && (
        <section aria-label="Delivery calendar" dir="ltr">
          <h3>Delivery calendar</h3>
          <p>Physical site · <bdi>{displayValue(calendar.site)}</bdi></p>
          {typeof setup === "number" && setup > 0 && (
            <p dir="ltr">Setup takes {setup} {setup === 1 ? "minute" : "minutes"} per job on each station it uses.</p>
          )}
          {r.calendar_hold ? (
            <p className="desk-warning">
              {r.calendar_hold} Check the site and transport time under Capacity and cost before comparing
              on-demand delivery.
            </p>
          ) : (
            <p>
              {r.arrival_min == null || !calendar.site
                ? "No confirmed arrival"
                : "Modeled arrival · " + shiftCalendar(r.arrival_min)}
            </p>
          )}
          {gaps.length > 0 && (
            <div className="desk-warning" dir="ltr">
              <p>Check free minutes under Capacity and cost before relying on the schedule.</p>
              <ul>
                {gaps.map(({ station, detail }) => (
                  <li key={station}><bdi>{station}</bdi> · {detail}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
      {rowsAt(r, ["alternatives"]).length > 0 && (
        <section aria-label="Supply routes" dir="ltr">
          <h3>Comparable supply routes</h3>
          <p>Each amount covers one lot. Excluded routes have no total.</p>
          <ul className="desk-list">
            {rowsAt(r, ["alternatives"]).map((row, i) => (
              <li key={i}>
                <b>{titleCase(String(row.route))}</b>
                {(row.route !== "stock" || row.plant != null) && (
                  <> · <bdi>{row.plant ? displayValue(row.plant) : "Unknown site"}</bdi></>
                )}
                {" · "}
                {moneyOutput(row.total_cents, String(readPath(plan.inputs, ["spares", "cost", "currency"])))}
                <p>{row.reason ? "Excluded · " + row.reason : "Comparable in this simulation"}</p>
                <SupplyTerms plan={plan} row={row} index={i} />
                {row.ceiling_cents != null && (
                  <small>
                    Break-even limit ·{" "}
                    {moneyOutput(
                      row.ceiling_cents,
                      String(readPath(plan.inputs, ["spares", "cost", "currency"])),
                    )}{" "}
                    per piece
                  </small>
                )}
              </li>
            ))}
          </ul>
          <Facts
            values={{
              source_reconciled: readPath(r, ["reconciled"]),
              sample_count: readPath(r, ["lead_samples"]),
              median_lead_days: readPath(r, ["median_lead_days"]),
              shortage_days: readPath(r, ["shortage_days"]),
              late_deliveries: readPath(r, ["late_deliveries"]),
              source_gaps: readPath(r, ["missing_periods"]),
              conflicting_movements: readPath(r, ["conflict_ids"]),
              mismatched_locations: readPath(r, ["location_conflicts"]),
              lot_reviewed: readPath(r, ["lot_reviewed"]),
              supplier_lead_days: readPath(r, ["supplier_lead_days"]),
            }}
          />
        </section>
      )}
      {r.capacity && (
        <>
          <h3>Spare part operations</h3>
          <Schedule result={r.capacity} />
        </>
      )}
      <details className="desk-fold">
        <summary>Drawing, lot and local spend assumptions</summary>
        <Facts
          values={{
            ...(readPath(plan.inputs, ["spares", "baseline"]) as object),
            source: readPath(plan.inputs, ["spares", "source"]),
          }}
        />
        <Facts
          values={{
            declared_local: moneyOutput(
              readPath(r, ["local_cents"]),
              String(readPath(plan.inputs, ["spares", "cost", "currency"])),
            ),
            imported: moneyOutput(
              readPath(r, ["imported_cents"]),
              String(readPath(plan.inputs, ["spares", "cost", "currency"])),
            ),
            unattributed: moneyOutput(
              readPath(r, ["unallocated_cents"]),
              String(readPath(plan.inputs, ["spares", "cost", "currency"])),
            ),
          }}
        />
        <p>
          A reseller address alone cannot establish local origin. This simulation produces no official local
          content score.
        </p>
      </details>
    </>
  );
}

function Tools({ plan, invoice, edit }: {
  plan: Simulation;
  invoice: ReturnType<typeof invoiceComparison>;
  edit?: EditField;
}) {
  const result = invoice?.sector ?? plan.report.sector;
  const gap = result.fixture_gap;
  const checks = fixtureChecks(plan.inputs, gap);
  const hasBid = !!readPath(plan.inputs, ["tooling", "bid"]);
  const noTarget = readPath(plan.inputs, ["tooling", "target_cents_per_pair"]) === null;
  const unscoped = !!readPath(result, ["bid_missing"]) && readPath(result, ["converted_bid_cents"]) != null;
  return (
    <>
      {gap && (
        <section className="desk-warning" aria-label="Fixture coverage" dir="ltr">
          <h3>Check both sides on fixture <bdi>{gap.fixture}</bdi></h3>
          {!!gap.sizes.length && <p>Missing pairs by size · <bdi>{gap.sizes.join(", ")}</bdi>.</p>}
          <p>Check the left and right assignments for the ordered size and market. Delivery is on hold.</p>
          {!!readPath(plan.inputs, ["sheets", "uses"]) && (
            <p>Replace the family worksheet or detach it from this draft before running edited rows.</p>
          )}
          <ul className="desk-list">
            {checks.map((row) => (
              <li className="desk-spread" key={row.index}>
                <span>
                  <bdi>{row.id}</bdi> · Size <bdi>{row.size}</bdi> · <bdi>{row.market}</bdi> · Fixture <bdi>{row.fixture}</bdi>
                </span>
                {edit && (
                  <button className="btn sm" type="button" aria-label={"Review fixture for " + row.id}
                    onClick={() => edit(["tooling", "uses", row.index, "fixture"])}>
                    Review fixture
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <h3>Pairs and tool life</h3>
      <Facts
        values={{
          good_pairs: result.pairs,
          starts_by_size: result.starts,
          required_cycles: result.cycles,
          available_cycles: readPath(result, ["available_cycles"]),
          distinct_uses: readPath(result, ["use_count"]),
          affected_uses: readPath(result, ["affected_uses"]),
          ...(result.conflict_ids?.length ? { conflicting_uses: result.conflict_ids } : {}),
        }}
      />
      <p>
        Each size rounds up separately. A shared shape can still have different duties, sides, markets and
        release conditions.
      </p>
      {!!readPath(result, ["ramp"]) && (
        <details className="desk-fold">
          <summary>Weekly ramp and demand</summary>
          <p>
            This check compares total due pairs with accepted pairs across sizes. Confirm the size mix
            separately before setting a delivery date.
          </p>
          <Facts
            values={{
              demand_by_size: readPath(result, ["demand_by_size"]),
              demand_conflicts: readPath(result, ["demand_conflicts"]),
            }}
          />
          <Facts values={readPath(result, ["ramp"]) as object} />
        </details>
      )}
      {invoice?.hold && <p className="desk-warning">{invoice.hold}</p>}
      {(hasBid || invoice) && (
        <details className="desk-fold">
          <summary>{hasBid ? "Bid, invoices and rejected pieces" : "Invoices and rejected pieces"}</summary>
          {unscoped && (
            <p className="desk-warning">
              This bid shows currency conversion only. Confirm the process route and every covered use
              before comparing the bid.
            </p>
          )}
          <Facts
            values={{
              ...(hasBid && {
                bid_comparable: readPath(result, ["bid_comparable"]),
                [unscoped ? "illustrative_conversion" : "converted_bid"]: moneyOutput(
                  readPath(result, ["converted_bid_cents"]),
                ),
              }),
              ...(invoice && {
                invoice_total: moneyOutput(readPath(result, ["invoice_cents"])),
                invoice_comparison_route: invoice.route && titleCase(invoice.route),
                "Error per pair (US cents)": result.error_each_cents,
                matched_count: readPath(result, ["matched_count"]),
                excluded_count: readPath(result, ["excluded_count"]),
                invoice_conflicts: readPath(result, ["invoice_conflicts"]),
                duplicate_invoices: readPath(result, ["duplicate_invoices"]),
                excluded_invoices: readPath(result, ["excluded_invoices"]),
                validation_samples: readPath(result, ["validation_samples"]),
                accepted_actual: readPath(result, ["accepted_actual"]),
                rejected_pieces: result.rejected_pieces,
                discarded_cycles: result.discarded_cycles,
                downtime_minutes: result.downtime_minutes,
                rework_minutes: result.rework_minutes,
                late_starts: result.late_starts,
                late_shipments: result.late_shipments,
              }),
            }}
          />
          {invoice ? (
            <p>
              Each matched invoice counts once. A total stays unknown until every matched invoice includes
              that measurement. These figures do not confirm a saving.
            </p>
          ) : (
            <p>No invoices were supplied.</p>
          )}
        </details>
      )}
      {result.process_review && (
        <div className="desk-warning">
          <b>Process review required</b>
          <p>{displayValue(readPath(result, ["process_gaps"]))}</p>
        </div>
      )}
      <details className="desk-fold">
        <summary>Physical fixture and transfer</summary>
        <Facts
          values={{
            serial: readPath(plan.inputs, ["tooling", "tool", "serial"]),
            remaining_cycles: readPath(result, ["available_cycles"]),
            cycles_consumed: readPath(result, ["cycles_spent"]),
            cycles_restored: readPath(result, ["cycles_restored"]),
            cycle_sensitivity: readPath(result, ["cycle_sensitivity"]),
            retired: readPath(result, ["retired"]),
            in_transit: readPath(result, ["in_transit"]),
            cycle_conflicts: readPath(result, ["cycle_conflicts"]),
            sunk_purchase: moneyOutput(readPath(result, ["sunk_cents"])),
            remaining_book_value: moneyOutput(readPath(result, ["remaining_book_cents"])),
          }}
        />
        <p>Service and replacement life are assumptions until a toolmaker supplies supporting records.</p>
        <h4>Transfer review</h4>
        {!readPath(plan.inputs, ["tooling", "transfer", "receipts"]) &&
          readPath(result, ["transfer_status"]) === "review" && (
            <p className="desk-note">
              This plan assumes receipt. A documented transfer needs the owner’s authorization, a receipt
              and a receiving inspection.
            </p>
          )}
        {readPath(plan.inputs, ["tooling", "transfer"]) ? (
          <Facts values={readPath(plan.inputs, ["tooling", "transfer"]) as object} />
        ) : (
          <p>No transfer record supplied. Receipt and inspection remain unverified.</p>
        )}
      </details>
      <h3>Alternatives for this order</h3>
      <div className="desk-grid">
        {result.options?.map((row) => (
          <article className="plan-choice" key={row.action}>
            <div className="desk-spread">
              <b>{titleCase(row.action)}</b>
              <Badge status={row.plan} />
            </div>
            <strong>{row.total_cents == null ? "Cost unknown" : moneyOutput(row.total_cents)}</strong>
            {row.fee_ceiling_cents != null && (
              <p>Maximum separate fee · {moneyOutput(row.fee_ceiling_cents)}</p>
            )}
            {row.rounded_pair_cents != null && <p>{moneyOutput(row.rounded_pair_cents)} per accepted pair</p>}
            <p dir="auto">
              {noTarget ? "No target entered." : orderTarget(row)?.text ?? "Target comparison unavailable"}
            </p>
            {row.calendar ? (
              <details className="desk-fold">
                <summary>{titleCase(row.action)} calendar</summary>
                <p>
                  {row.calendar.arrival_min == null
                    ? "No confirmed arrival"
                    : "Modeled arrival · " + shiftCalendar(row.calendar.arrival_min)}
                  {row.calendar.late ? " · After launch" : ""}
                </p>
                {row.short_min > 0 && (
                  <p className="desk-warning" dir="ltr">
                    The shift needs {row.short_min} more {row.short_min === 1 ? "minute" : "minutes"} for this option.
                  </p>
                )}
                <Schedule result={row.calendar} />
              </details>
            ) : (
              <p>No dated shift calendar. Delivery remains unknown.</p>
            )}
            <p dir="ltr">
              {row.required_min} min required
              {row.shift_needed_min != null && row.shift_needed_min > row.required_min &&
                ` for this order plus ${row.shift_needed_min - row.required_min} min already committed. ${row.shift_needed_min} min in total`}
              {" · "}{row.short_min} min short
            </p>
            <p dir="ltr">{row.cycles_short} cycles short</p>
            {row.cycle_limit && (
              <p className="desk-warning">
                Other orders reserve {row.cycle_limit.reserved} of {row.cycle_limit.rated} rated cycles.
                Even after service, at most {row.cycle_limit.available} cycles remain for this order.
              </p>
            )}
            {row.fee_by_size_cents && Object.keys(row.fee_by_size_cents).length > 0 && (
              <details className="desk-fold">
                <summary>Fee by size</summary>
                <Facts
                  values={Object.fromEntries(
                    Object.entries(row.fee_by_size_cents).map(([k, v]) => [k, moneyOutput(v)]),
                  )}
                />
              </details>
            )}
          </article>
        ))}
      </div>
      <h3>Facility and chemistry review</h3>
      <Facts values={readPath(plan.inputs, ["tooling", "facility"]) as object} />
      <Facts
        values={Object.fromEntries(
          ["evidence_status", "missing_evidence", "transfer_status", "transfer_differences"].map((k) => [
            k,
            readPath(result, [k]),
          ]),
        )}
      />
      <MaterialReview key={plan.input_sha256} plan={plan} />
      <details className="desk-fold">
        <summary>Styles, sizes and market uses</summary>
        <ul className="desk-list">
          {rowsAt(plan.inputs, ["tooling", "uses"]).map((use, i) => (
            <li key={i}>
              <b>
                {displayValue(use.style)} · {displayValue(use.size)} · {displayValue(use.side)}
              </b>
              <p>
                Use {displayValue(use.id)} · {displayValue(use.market)} · {displayValue(use.season)} ·{" "}
                {displayValue(use.fixture)} · Rev {displayValue(use.revision)} · {displayValue(use.unit)}
                {use.size_system != null && <> · {displayValue(use.size_system)} sizing</>}
              </p>
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}

function Schedule({
  result,
  prior,
  portfolio,
  edit,
}: {
  edit?: EditField;
  result: CalendarResult;
  prior?: CalendarResult;
  portfolio?: Inputs;
}) {
  const [week, select] = useState(0);
  const weeks = calendarWeeks(result, portfolio);
  const current = weeks.includes(week) ? week : (weeks[0] ?? 0);
  const start = current * 10080;
  const rows = calendarSlots(result).filter((a) => a.start < start + 10080 && a.end > start);
  const jobs = new Map(rowsAt(portfolio, ["jobs"]).map((job) => [job.id, job]));
  const limit = Math.max(480, ...rows.map((a) => Math.min(a.end - start, 10080)));
  const changes = prior ? describeImpact(prior, result) : [];
  return (
    <>
      <div className="desk-spread">
        <p>
          Elapsed minutes · {result.zone} · {result.assignments.length} scheduled in the model
        </p>
        {weeks.length > 0 && (
          <Field label="Week">
            <select value={current} onChange={(e) => select(Number(e.target.value))}>
              {weeks.map((n) => (
                <option key={n} value={n}>
                  Week {n + 1}
                </option>
              ))}
            </select>
          </Field>
        )}
      </div>
      {portfolio && <Capacity edit={edit} portfolio={portfolio} start={start} result={result} />}
      {changes.length > 0 && (
        <ul className="desk-warning">
          {changes.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ul>
      )}
      {result.unbooked.length > 0 && (
        <div className="desk-warning">
          <b>{result.unbooked.length} operations could not be scheduled</b>
          {result.unbooked.map((u, i) => (
            <p key={i} dir="ltr">
              <bdi>{u.id}</bdi> · {u.reason}
              {u.alternative_minute != null &&
                " · Earliest alternative " + shiftCalendar(u.alternative_minute)}
            </p>
          ))}
        </div>
      )}
      <h3>Scheduled operations</h3>
      {!rows.length && <p dir="ltr">No operations scheduled this week.</p>}
      <ul className="desk-list">
        {rows.map((row) => {
          const pos = Math.max(0, row.start - start);
          return (
            <li key={row.id + "-" + row.start}>
              <div className="desk-spread">
                <b>{row.id}</b>
                <span>
                  {shiftCalendar(row.start)} to {shiftCalendar(row.end)}
                </span>
              </div>
              <div className="plan-span" aria-hidden="true">
                <i
                  style={{
                    marginInlineStart: (pos * 100) / limit + "%",
                    width: ((Math.min(limit, row.end - start) - pos) * 100) / limit + "%",
                  }}
                />
              </div>
              {portfolio && (
                <p>
                  Material ready ·{" "}
                  {jobs.get(row.id)?.material_ready === undefined
                    ? "No separate constraint"
                    : jobs.get(row.id)?.material_ready === null
                      ? "Unknown"
                      : shiftCalendar(Number(jobs.get(row.id)?.material_ready))}
                </p>
              )}
              <small dir="ltr">
                {row.batch && row.batch + " · "}{row.resources.join(" · ")} · {row.end - row.start} min
                {row.setup_min ? " including " + row.setup_min + " min setup" : ""}
              </small>
            </li>
          );
        })}
      </ul>
      <p>
        Times show elapsed intervals from the start of the plan. A slot here never reserves equipment.
      </p>
    </>
  );
}

function Ledger({ plan, edit }: { plan: Simulation; edit?: EditField }) {
  const r = plan.report.portfolio;
  const amount = (value?: number | null) => (r.currency ? moneyOutput(value, r.currency) : "—");
  const cashAmount = (value?: number | null) =>
    r.finance?.cash_currency ? moneyOutput(value, r.finance.cash_currency) : "—";
  return (
    <>
      <Finance plan={plan} />
      <OrderReconciliation plan={plan} edit={edit} />
      <h3>
        Finance reconciliation · {r.period ?? "Period unknown"} · {r.currency ?? "Currency unknown"}
      </h3>
      <p>A dash means the ledger lacks comparable evidence. Assumptions cannot establish realized savings.</p>
      <Facts
        values={{
          identified: amount(r.identified_cents),
          approved: amount(r.approved_cents),
          committed: amount(r.committed_cents),
          modeled_difference: amount(r.simulated_benefit_cents),
          realized: amount(r.realized_cents),
          accepted_units: r.accepted,
          allocated_cost: amount(r.actual_cents),
          unallocated_residual: amount(r.residual_cents),
        }}
      />
      <details className="desk-fold">
        <summary>Inspect baseline, charges, returns and exclusions</summary>
        <Facts
          values={
            (readPath(plan.inputs, ["portfolio", "ledger"]) as object) ?? { status: "No ledger supplied" }
          }
        />
        <p>Source amounts use minor units. Check exchange terms before comparing currencies.</p>
        <Facts values={{ charge_conflicts: r.charge_conflicts }} />
      </details>
      <section aria-label="Capital overview">
        <h3>Capital alternatives</h3>
        {r.cash_hold && (
          <p className="desk-warning">{r.cash_hold} Review Investment assumptions and run the scenario again.</p>
        )}
        <CashWarning gap={r.dated_flow_gap} route={r.dated_candidate_gap} />
        <Facts
          values={{
            capital: cashAmount(r.initial_cents),
            annual_net: cashAmount(r.annual_net_cents),
            payback_status: r.payback_status,
            years_to_payback: r.payback_years?.toFixed(2),
            net_present_value: cashAmount(r.npv_cents),
            unassigned: r.unassigned_orders,
            missing_estimates: r.missing_orders,
            conflicts: r.conflicting_candidates,
          }}
        />
      </section>
      <InvestmentCases plan={plan} />
      {!r.capital_options?.length &&
        r.allocations?.map((a, i) => (
          <p key={i}>
            <b>{a.id}</b> · {a.orders.length ? a.orders.join(", ") : "No incremental orders"}
          </p>
        ))}
      <Disruption plan={plan} edit={edit} />
    </>
  );
}

export function PlanReportView({
  plan: recorded,
  prior: earlier,
  held,
  dirty,
  edit,
}: {
  edit?: EditField;
  plan: Simulation;
  prior?: Simulation;
  held: boolean;
  dirty: boolean;
}) {
  const [selected, select] = useState("Result");
  const tab = held ? "Sources" : selected;
  const plan = financeView(recorded);
  const prior = earlier && !("stale" in earlier && earlier.stale) ? financeView(earlier) : undefined;
  const r = plan.report;
  const invoice = invoiceComparison(plan.inputs, r.sector);
  const filtered = invoice && invoice.sector !== r.sector ? { ...r, sector: invoice.sector } : null;
  const hiddenFigures = plan !== recorded ? "financial" : filtered ? "invoice" : null;
  const heading =
    tab === "Schedule"
      ? "Shift and reservation review"
      : tab === "Finance"
        ? "Portfolio costs and postings"
        : r.summary;
  const priority =
    plan.sector === "spares"
      ? [
          "First shortage", "Missing at first shortage", "Mill shortfall", "Break-even price",
          "Estimated difference", "Hypothetical unit threshold", "Scenario difference",
        ]
      : ["Starts needed", "Free time", "Refurbish shortfall", "Refurbish over target"];
  const main = priority.flatMap((label) => r.metrics.filter((m) => m.label === label));
  return (
    <section className="desk-panel plan-report" aria-label="Scenario results">
      <div className="desk-spread">
        <h2>{held ? "Saved result is out of date" : dirty ? "Previous result" : heading}</h2>
        {held || heading === r.summary ? (
          <Badge status={held ? "hold" : r.status} />
        ) : (
          <span>
            Whole scenario · <Badge status={r.status} />
          </span>
        )}
      </div>
      {held ? (
        <p className="desk-warning" role="status">
          Check the assumptions and run the scenario again before using the prices or schedule.
        </p>
      ) : dirty && (
        <p className="desk-warning" role="status">
          Assumptions changed. Run the scenario to update these results before saving.
        </p>
      )}
      {plan !== recorded && r.sector.carrying_hold && (
        <p className="desk-warning">{r.sector.carrying_hold}</p>
      )}
      {tab === "Result" && <MetricList rows={main} report={r} prior={prior?.report} />}
      {tab === "Result" && plan.sector === "spares" && <TrialPrice plan={plan} />}
      {!held && (
        <nav className="desk-selector" aria-label="Planning results">
          {["Result", "Schedule", "Finance", "Sources"].map((k) => (
            <button key={k} type="button" aria-pressed={tab === k} onClick={() => select(k)}>
              {k}
            </button>
          ))}
        </nav>
      )}
      {tab === "Result" && (
        <>
          {!!r.blockers.length && (
            <section className="desk-warning">
              <b dir="auto">Needs attention · {r.blockers.length}</b>
              {r.blockers.map((b, i) => (
                <p key={i} dir="auto">
                  <b>{b.message}</b> <bdi>{b.owner}</bdi> · {b.action}
                </p>
              ))}
            </section>
          )}
          {plan.sector === "spares" ? <Stock plan={plan} /> : <Tools plan={plan} invoice={invoice} edit={edit} />}
          <details className="desk-fold">
            <summary>All measurements and denominators</summary>
            <MetricList rows={r.metrics} report={r} prior={prior?.report} />
          </details>
        </>
      )}
      {tab === "Schedule" && (
        <>
          <h3>Shared resources · portfolio</h3>
          <p>
            These jobs use the separate shared schedule in Assumptions. Move the earliest start or change a
            reservation to test a delay.
          </p>
          <Schedule
            edit={edit}
            result={r.portfolio}
            prior={prior?.report.portfolio}
            portfolio={plan.inputs.portfolio as Inputs}
          />
        </>
      )}
      {tab === "Finance" && (
        <>
          <p className="desk-note">
            Portfolio totals use separate orders. A change to one part or tool does not update those orders.
          </p>
          <nav className="desk-actions" aria-label="Finance sections">
            <a className="btn sm" href="#plan-postings">
              Order totals
            </a>
            <a className="btn sm" href="#plan-dependencies">
              Supply risk
            </a>
            <a className="btn sm" href="#plan-family">
              Assembly impact
            </a>
          </nav>
          <Ledger plan={plan} edit={edit} />
        </>
      )}
      {tab === "Sources" && (
        <>
          <ReviewTrail plan={plan} />
          <h3>Assumptions and limits</h3>
          {r.assumptions.map((note) => (
            <p key={note}>{note}</p>
          ))}
          <p>Disabled actions · {r.denied_actions.map(titleCase).join(" · ")}</p>
          <div className="desk-source">
            Input SHA-256 <code>{plan.input_sha256}</code>
          </div>
          <div className="desk-source">
            Result SHA-256 <code>{plan.result_sha256}</code>
          </div>
          <SourceData value={plan.inputs} />
          {hiddenFigures && (
            <p className="desk-warning">
              This view hides {hiddenFigures} figures that the recorded inputs cannot support. The result hash
              still identifies the original saved calculation.
            </p>
          )}
          <SourceData
            label={held ? "Historical calculation · on hold" : hiddenFigures
              ? "Calculation with unsupported " + hiddenFigures + " figures hidden"
              : "Full calculation"}
            value={filtered ?? r}
          />
        </>
      )}
    </section>
  );
}
