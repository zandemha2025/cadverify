"use client";

import { useState } from "react";
import { Field } from "./components";
import { displayValue } from "./facts";
import { readPath, rowsAt, type Simulation } from "./simulation";

export function MaterialReview({ plan }: { plan: Simulation }) {
  const [search, filter] = useState("");
  const [page, turn] = useState(0);
  const result = plan.report.sector;
  const coverage = result.material_review;
  const records = rowsAt(plan.inputs, ["tooling", "evidence"]);
  const matches = records
    .map((row, index) => ({ row, check: result.report_findings?.[index] }))
    .filter(({ row, check }) =>
      [row.reference, row.list, row.market, row.lot, check?.reason].some((v) =>
        String(v ?? "")
          .toLowerCase()
          .includes(search.trim().toLowerCase()),
      ),
    );
  const size = 10;
  const start = page * size;
  return (
    <section aria-label="Material evidence by use" className="desk-stack">
      {coverage && (
        <>
          <h3>Coverage on day {String(readPath(plan.inputs, ["tooling", "facility", "run_day"]))}</h3>
          <div className="desk-grid">
            {Object.entries(coverage).map(([list, c]) => (
              <article key={list} className="plan-choice">
                <b>
                  {list === "RSL" ? "Finished materials" : "Manufacturing inputs"} · {list}
                </b>
                <strong>
                  {c.hold ? "Hold" : c.exemption.reason ? "Exempt in this exercise" : "For review"}
                </strong>
                {c.required != null ? (
                  <p>
                    {c.covered} of {c.required} uses covered
                  </p>
                ) : c.exemption.reason ? (
                  <p>
                    {c.exemption.reason} · {c.exemption.reviewer}
                  </p>
                ) : (
                  <p>No individual coverage established.</p>
                )}
                {c.adverse && <p>Resolve failures or conflicting references with quality.</p>}
                {c.uncovered.length > 0 && (
                  <details className="desk-fold">
                    <summary>
                      {c.uncovered.length} uncovered · {list}
                    </summary>
                    <p>{c.uncovered.join(" · ")}</p>
                  </details>
                )}
              </article>
            ))}
          </div>
          <p>These reports are assumptions. Only qualified reviewers can determine actual applicability.</p>
        </>
      )}
      {records.length > size && (
        <Field label="Find a material report">
          <input
            type="search"
            value={search}
            onChange={(e) => {
              filter(e.target.value);
              turn(0);
            }}
            placeholder="Reference, lot, market or reason"
          />
        </Field>
      )}
      {matches.length ? (
        <>
          {records.length > size && (
            <div className="desk-actions">
              <button type="button" className="btn sm ghost" onClick={() => turn(page - 1)} disabled={!page}>
                Previous reports
              </button>
              <small>
                {start + 1}–{Math.min(start + size, matches.length)} of {matches.length} reports
              </small>
              <button
                type="button"
                className="btn sm ghost"
                onClick={() => turn(page + 1)}
                disabled={start + size >= matches.length}
              >
                Next reports
              </button>
            </div>
          )}
          <ol className="desk-list" start={start + 1}>
            {matches.slice(start, start + size).map(({ row: e, check }, i) => (
              <li key={i}>
                <b>
                  {displayValue(e.list)} · Edition {displayValue(e.edition)}
                </b>
                <p>
                  Site {displayValue(e.site)} · Lot {displayValue(e.lot)} · Reference{" "}
                  {displayValue(e.reference)}
                </p>
                <p>
                  Reported result · {displayValue(e.result)} · Expires day {displayValue(e.expires)}
                </p>
                {check && (
                  <p>
                    {check.reason}
                    {check.uses ? " · " + check.uses + " uses" : ""}
                  </p>
                )}
                <details className="desk-fold">
                  <summary>Review details · {displayValue(e.reference)}</summary>
                  <p>
                    Reviewer {displayValue(e.reviewer)} · Day {displayValue(e.review_day)} · Issuer{" "}
                    {displayValue(e.issuer)} · Method {displayValue(e.method)}
                  </p>
                  <p>
                    Market {displayValue(e.market)} · Formulation {displayValue(e.formulation)} · Colorant{" "}
                    {displayValue(e.colorant)} · Operation {displayValue(e.operation)}
                  </p>
                  <p>Listed uses · {displayValue(e.applies_to)}</p>
                </details>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <p>{records.length ? "No matching reports." : "No material reports supplied."}</p>
      )}
    </section>
  );
}
