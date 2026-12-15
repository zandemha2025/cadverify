"use client";

import { useState, type FormEvent } from "react";
import { Field, Save } from "./components";
import type { Usage } from "./domain";
import { Facts, displayValue } from "./facts";
import { matchReference, readReturn, template } from "./plan-files";
import { moneyOutput, readPath, rowsAt, type Inputs, type Saved, type Simulation } from "./simulation";

function SourceControl({ result, plan }: { result: Inputs; plan: Simulation }) {
  const bill = plan.evidence?.sources.find((row) => row.source === "sap");
  const controls = readPath(bill, ["controls"]);
  return (
    <section className="desk-stack" aria-label="Linked source comparison">
      <h3>Check the linked exports</h3>
      <p>
        Compare active order lines with this part and drawing. Inventory movements, quotations and route
        amounts in the simulation remain assumptions.
      </p>
      <Facts
        values={{
          sources: result.source_count,
          linked_rows: result.linked_rows,
          imported_usable_pieces: result.usable_pieces,
          scenario_opening_pieces: result.opening_pieces,
          dependencies: result.dependency_rows,
          missing: result.missing,
          exceptions: result.issues,
          ordered_after_cancellations: result.active_order_units,
          invoice_checks: Object.keys((result.invoice_checks as Inputs) ?? {}).length
            ? result.invoice_checks
            : "No linked order",
          external_writes: result.external_writes,
        }}
      />
      {rowsAt(controls, ["orders"]).map((r, i) => (
        <details className="desk-fold" key={String(r.line_sha256)}>
          <summary>
            Order line {i + 1} · {displayValue(r.comparison)}
          </summary>
          <Facts values={r} />
        </details>
      ))}
      <p>
        Compare the invoiced quantity at the order rate, excluding tax. Only an import administrator sees the
        source amounts. A match establishes neither payment nor savings.
      </p>
      <details className="desk-fold">
        <summary>Source versions</summary>
        {plan.evidence?.sources.map((row) => (
          <div key={row.source}>
            <b>
              {row.source} · {row.held ? "On hold" : row.current ? "Current" : "Out of date"}
            </b>
            <Facts
              values={{
                last_event: readPath(row, ["controls", "last_event"]),
                valid_from: readPath(row, ["valid_from"]),
                valid_until: readPath(row, ["valid_until"]),
                drawing: readPath(row, ["controls", "drawings"]),
                linked_records: readPath(row, ["controls", "kinds"]),
                mapping: row.mapping_version,
                snapshot: row.snapshot_hash,
              }}
            />
          </div>
        ))}
      </details>
    </section>
  );
}

function Returned({ row }: { row: Inputs }) {
  const amount = (key: string) => (row[key] == null ? "Unknown" : moneyOutput(row[key]));
  const count = (key: string) => (Array.isArray(row[key]) ? row[key].length : 0);
  return (
    <section aria-label="Returned record comparison" className="desk-stack">
      <h3>
        Against saved version {String(row.forecast_version)} · {String(row.route)}
      </h3>
      <p className={row.reconciled ? "desk-note" : "desk-warning"} role="status">
        {row.reconciled
          ? "Matched in this simulation."
          : "Hold · Check quantities, amounts and excluded records."}{" "}
        No measured savings or validation samples.
      </p>
      <Facts
        values={{
          saved_estimate: amount("estimate_cents"),
          invoice_total: amount("invoice_cents"),
          difference: amount("error_cents"),
          target_gap: amount("target_gap_cents"),
          difference_in_cents_per_accepted_pair: row.error_cents_per_pair,
          accepted_pairs: row.accepted_pairs,
          planned_pairs: row.expected_pairs,
          rows: row.rows,
          matched_invoices: count("matched"),
          excluded_invoices: count("excluded"),
          excluded_rows: row.excluded_rows,
          duplicate_rows: row.duplicates,
          missing_price: count("unpriced"),
        }}
      />
      {count("unpriced") > 0 && (
        <details className="desk-fold">
          <summary>Invoices without a price · {count("unpriced")}</summary>
          <p>{displayValue(row.unpriced)}</p>
        </details>
      )}
      {rowsAt(row, ["excluded"]).map((item) => (
        <p key={String(item.invoice)}>
          {String(item.invoice)} · {String(item.reason)}
        </p>
      ))}
      <details className="desk-fold">
        <summary>Production, timing and file evidence</summary>
        <Facts
          values={{
            ...(row.scope as Inputs),
            matched: row.matched,
            rejected_left: row.rejected_left,
            rejected_right: row.rejected_right,
            discarded_cycles: row.discarded_cycles,
            late_starts: row.late_starts,
            late_shipments: row.late_shipments,
            rework_minutes: row.rework_minutes,
            downtime_minutes: row.downtime_minutes,
            validation_samples: row.validation_samples,
            external_writes: row.external_writes,
            saved_result_sha256: row.forecast_sha256,
            file_sha256: row.file_sha256,
          }}
        />
      </details>
    </section>
  );
}

type Props = {
  plan: Simulation;
  usage: Usage | null;
  saved?: Saved;
  preview: (next: Inputs) => void;
  writable: boolean;
  busy: boolean;
  dirty: boolean;
  pending: (value: boolean) => void;
};
export function Pilot({ plan, usage, saved, preview, writable, busy, dirty, pending }: Props) {
  const [error, fail] = useState("");
  const [reading, read] = useState(false);
  const tool = plan.sector === "tooling";
  const sync = readPath(plan.report.sector, ["source_check"]) as Inputs | undefined;
  const trial = readPath(plan.report.sector, ["returned"]) as Inputs | undefined;
  const route = readPath(plan.inputs, ["tooling", "estimate_route"]);
  const chosen = rowsAt(plan.report.sector, ["options"]).find((option) => option.action === route);
  const aligns = !!usage && (!plan.usage_id || plan.report.sector.reference_matches === false);
  const editable = writable && !busy && !dirty && !reading;
  const same = saved && !saved.stale && saved.input_sha256 === plan.input_sha256;
  const gap = plan.report.sector.fixture_gap;
  const canUpload = !!chosen && same && !aligns && !plan.report.sector.process_review && !gap;
  const updates = rowsAt(saved, ["source_changes"]);
  const order = readPath(plan.inputs, ["tooling", "order"]);
  if (
    !aligns &&
    !sync &&
    !updates.length &&
    !(tool && (order || readPath(plan.inputs, ["tooling", "tool", "fixture"])))
  )
    return null;
  function attempt(fn: () => void) {
    fail("");
    try {
      fn();
    } catch (e) {
      fail(e instanceof Error ? e.message : "Check the selected part.");
    }
  }
  function prepare(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!editable) return;
    const values = new FormData(e.currentTarget);
    const next = structuredClone(plan.inputs);
    delete next.returns;
    delete (next.tooling as Inputs).invoice_route;
    Object.assign(next.tooling as Inputs, {
      estimate_route: values.get("route"),
      order: String(values.get("order")).trim(),
      invoices: [],
    });
    preview(next);
  }
  function download() {
    if (!saved) return;
    const url = URL.createObjectURL(new Blob([template(saved)], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "return-template-v" + saved.version + ".csv";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function upload(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!saved || !canUpload || !editable) return;
    const file = new FormData(e.currentTarget).get("csv");
    if (!(file instanceof File)) return;
    read(true);
    fail("");
    try {
      preview(await readReturn(saved, file));
    } catch (e) {
      fail(e instanceof Error ? e.message : "Select a UTF-8 CSV.");
    } finally {
      read(false);
    }
  }
  return (
    <section className="desk-panel desk-stack plan-pilot" aria-label="Pilot comparison">
      {!!updates.length && (
        <div className="desk-warning">
          <strong>Linked exports changed since version {saved?.version}</strong>
          {updates.map((row) => (
            <p key={String(row.source)}>
              {String(row.source)} · {String(row.previous ?? "No file").slice(0, 12)} →{" "}
              {String(row.latest ?? "Removed").slice(0, 12)}
            </p>
          ))}
          <p>Rerun with the current exports and save a new version for review.</p>
        </div>
      )}
      {gap && <p role="status">Check fixture assignments in Results before comparing returned records.</p>}
      {aligns && !gap && usage && writable && (
        <div>
          <h3>Compare the saved part with this simulation</h3>
          <p>
            Use {usage.design.part_number}, revision {usage.design.revision}, at {usage.site}.{" "}
            {tool
              ? "Copy the CAD reference to matching fixture uses."
              : "Copy the matching part reference and clear the assumed supplier price."}{" "}
            This changes no drawing, approval or source record.
          </p>
          <button
            type="button"
            className="btn sm"
            disabled={!editable}
            onClick={() => attempt(() => preview(matchReference(plan, usage)))}
          >
            Match part reference
          </button>
        </div>
      )}
      {saved?.stale && plan.input_sha256 === saved.input_sha256 && (
        <p role="status">These are the earlier figures. Check the latest inputs before comparing them.</p>
      )}
      {sync && <SourceControl result={sync} plan={plan} />}
      {chosen && !trial && (
        <Facts
          values={{
            order_line: order,
            estimated_route: route,
            planned_pairs: readPath(plan.report.sector, ["pairs"]),
            estimate: chosen.total_cents == null ? "Unknown" : moneyOutput(chosen.total_cents),
          }}
        />
      )}
      {trial && <Returned row={trial} />}
      {tool && writable && (
        <>
          {(!route || !!saved?.stale || !!trial) && (
            <details className="desk-fold">
              <summary>Prepare a frozen estimate</summary>
              <p>
                Choose a single order line and route, run the estimate, then save it before using returned
                records. This removes invoices from the next estimate. Earlier versions keep their files.
              </p>
              <form className="desk-form" onSubmit={prepare} onChange={() => pending(true)}>
                <div className="desk-grid">
                  <Field label="Pilot order line">
                    <input required maxLength={160} name="order" defaultValue={String(order ?? "")} />
                  </Field>
                  <Field label="Estimated route">
                    <select required name="route" defaultValue={String(route ?? "")}>
                      <option value="">Choose a route</option>
                      {rowsAt(plan.report.sector, ["options"]).map((row) => (
                        <option value={String(row.action)} key={String(row.action)}>
                          {String(row.action)} ·{" "}
                          {row.total_cents == null ? "No price" : moneyOutput(row.total_cents)}
                        </option>
                      ))}
                    </select>
                  </Field>
                </div>
                <div>
                  <Save label="Run estimate" busy={busy} disabled={!editable || aligns} />
                </div>
              </form>
            </details>
          )}
          {!!route && (!chosen || plan.report.sector.process_review) && (
            <p role="status">Check paired yield and process eligibility before attaching a returned file.</p>
          )}
          {!!chosen && !gap && !plan.report.sector.process_review && !saved?.stale && !canUpload && (
            <p role="status">
              {trial
                ? "Save this comparison as a new version."
                : "Save this estimate before loading returned records."}
            </p>
          )}
          {canUpload && (
            <>
              <h3>{trial ? "Correct the returned records" : "Compare returned records"}</h3>
              <p>
                The template includes your saved order, fixture and version. Fill in the invoice and
                production details from records you may share. Leave an unknown final cost blank.
                Anyone with access to the saved scenario can see the file.
              </p>
              <div>
                <button className="btn sm" type="button" onClick={() => attempt(download)}>
                  Download return template
                </button>
              </div>
              <details className="desk-fold">
                <summary>How to fill in the CSV</summary>
                <p>
                  Keep identifiers as text, including leading zeros. Use one invoice per distinct production
                  and accepted inspection record. Return the complete file each time. Repeated identical lines
                  count once.
                </p>
                <p>
                  Map order and final cost in USD from purchasing, start and stop data from production, and
                  accepted pairs and rejected pieces from inspection. Use timestamps with a time zone. Enter
                  paid, cancelled or disputed in status. Missing or mismatched records stay out of the
                  comparison.
                </p>
              </details>
              <form className="desk-form" onChange={() => pending(true)} onSubmit={upload}>
                <Field label="Returned records CSV" hint="UTF-8 · 1,000 rows · 500 KB">
                  <input type="file" name="csv" accept=".csv,text/csv" required disabled={!editable} />
                </Field>
                <div>
                  <Save label="Compare returned file" busy={busy || reading} disabled={!editable} />
                </div>
              </form>
            </>
          )}
          {dirty && <p role="status">Run the edited assumptions or reset them before comparing files.</p>}
        </>
      )}
      {error && (
        <p role="alert" className="desk-warning">
          {error}
        </p>
      )}
    </section>
  );
}
