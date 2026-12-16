"use client";

import { useRef, useState } from "react";
import { Field, Problem } from "./components";
import { RequestProblem, type useOperation } from "./data";
import { detachWorksheets, readSheet, worksheetLabels as labels } from "./plan-files";
import { readPath, type Simulation } from "./simulation";

const hints: Record<string, string> = {
  uses: "Keep one stable ID per size, side, market and revision. Separate approved fixture revisions with |. A pair of pieces requires two matching sides.",
  demand:
    "Use the family use ID, site and week. Enter pair or piece to match the use. Compare totals with the requested pairs.",
  sites:
    "Each row needs a site and its external ID. Use | between permissions and start:end for suspensions. Enter planned order and transfer days under Facility, transfer and evidence to check permissions.",
  evidence:
    "Enter RSL for finished materials or MRSL for manufacturing inputs. List use IDs in applies_to separated by |. Enter yes or no for reviewed.",
  usages:
    "Keep the part, revision, site and occurrence together. Use id for a confirmed match, filename for an unresolved filename or missing for an unknown reference.",
  inspections:
    "Keep the certificate, site, lot, issuer and baseline intact. Use accepted, rejected or deviation for each finding. Include at most 128 distinct measurements.",
  offers:
    "Use whole cents for each amount. Enter price per piece and other costs for the lot. Leave unknown prices blank to see the limit. Include at most 32 distinct routes and plants.",
  plants:
    "Give each plant its own name, site, commodity and validity dates. A sister site cannot inherit approval.",
  movements:
    "Receipts and returns are positive. Issues, reservations, backorders and obsolete stock are negative. Enter yes or no in confirmed for every row. Keep the ID when you correct a row.",
};

type Props = {
  plan: Simulation;
  linked: { usage_id?: string; usage_version?: number };
  disabled: boolean;
  historical: boolean;
  held: boolean;
  request: ReturnType<typeof useOperation>;
  apply: (plan: Simulation) => void;
  pending: (hasFile: boolean) => void;
};

export function Worksheets({ plan, linked, disabled, historical, held, request, apply, pending }: Props) {
  const tables =
    plan.sector === "spares"
      ? [
          "movements",
          "plants",
          "usages",
          ...(["baseline_sha256", "lot", "certificate", "issuer", "site"].every(
            (key) => readPath(plan.inputs, ["spares", "evidence", key]),
          ) ? ["inspections"] : []),
          ...(readPath(plan.inputs, ["spares", "alternatives"]) ? ["offers"] : []),
        ]
      : ["uses", "demand", "sites", "evidence"];
  const receipts = Object.entries(plan.report.worksheets ?? {});
  const [table, choose] = useState(tables[0]);
  const [selected, select] = useState<File>();
  const [action, setAction] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const frozen = historical || !!plan.inputs.returns;
  if (frozen && !receipts.length) return null;
  const locked = request.busy || disabled;
  const body = { sector: plan.sector, inputs: plan.inputs, ...linked };
  function clear() {
    request.clear();
    select(undefined);
    if (input.current) input.current.value = "";
    pending(false);
  }
  function download() {
    setAction("download");
    void request.run(
      () => request.submit<{ csv: string }>("/planning/worksheet", { ...body, table }),
      ({ csv }) => {
        const href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = href;
        link.download = "simulation-" + table + ".csv";
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(href), 1000);
      },
    );
  }
  function replace(file: File) {
    setAction("preview");
    void request.run(
      async () => {
        let source;
        try {
          source = await readSheet(file);
        } catch {
          throw new RequestProblem(422, "Choose a nonempty UTF-8 CSV up to 500,000 bytes.");
        }
        return request.submit<Simulation>("/planning/worksheet", { ...body, table, source });
      },
      (value) => {
        clear();
        setAction("");
        apply(value);
      },
    );
  }
  function detach(name: string) {
    setAction("detach");
    const inputs = detachWorksheets(plan.inputs, [name]);
    void request.run(() => request.submit<Simulation>("/planning/preview", { ...body, inputs }), apply);
  }
  return (
    <details className="desk-fold plan-sheets">
      <summary>
        Scenario worksheets · CSV{receipts.length ? " · " + receipts.length + " attached" : ""}
      </summary>
      <div className="desk-form">
        {!frozen && (
          <>
            <p>
              Download the current rows, edit a copy and preview the replacement.
              Use only data you may share. Saving keeps the file with the simulation.
            </p>
            <div className="desk-grid">
              <Field label="Planning worksheet">
                <select
                  disabled={locked || !!selected}
                  value={table}
                  onChange={(event) => {
                    choose(event.target.value);
                    setAction("");
                  }}
                >
                  {tables.map((name) => (
                    <option value={name} key={name}>
                      {labels[name]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Worksheet CSV">
                <input
                  type="file"
                  ref={input}
                  accept=".csv,text/csv"
                  disabled={locked}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    request.clear();
                    setAction("");
                    select(file);
                    pending(!!file);
                  }}
                />
              </Field>
            </div>
            <p>
              {hints[table]} Up to 1,000 rows and 500,000 bytes per UTF-8 file. Keep the combined scenario
              below 1 MB.
            </p>
            <div className="desk-actions">
              <button
                className="btn sm"
                type="button"
                disabled={locked || !selected}
                onClick={() => selected && replace(selected)}
              >
                Preview worksheet
              </button>
              <button className="btn ghost sm" type="button" disabled={locked} onClick={download}>
                Download current rows
              </button>
              {selected && (
                <button className="btn ghost sm" type="button" disabled={request.busy} onClick={clear}>
                  Discard file
                </button>
              )}
            </div>
            {disabled && (
              <p className="desk-warning">Run or discard current changes before loading another file.</p>
            )}
            {action && <Problem error={request.error} />}
          </>
        )}
        {!!receipts.length && (
          <>
            {held ? (
              <p role="status" className="desk-warning">Saved worksheets on hold. Run the scenario again.</p>
            ) : historical || selected || disabled ? (
              <p role="status" className="desk-note">
                {historical
                  ? "Historical worksheets"
                  : "Previous calculation · Pending changes are excluded."}
              </p>
            ) : (
              <div role="status" className="desk-note">
                <b>{plan.report.status === "hold" ? "Simulation on hold" : "Ready for simulation review"}</b>
                {plan.report.sector.facility_status && (
                  <p>
                    Site {String(readPath(plan.inputs, ["tooling", "facility", "site"]))} ·{" "}
                    {plan.report.sector.facility_status}
                  </p>
                )}
                {plan.report.blockers.map((issue, i) => (
                  <p key={i}>
                    {issue.owner} · {issue.message}
                  </p>
                ))}
              </div>
            )}
            <ul className="desk-list">
              {receipts.map(([name, r]) => (
                <li key={name}>
                  <b>
                    {labels[name]} · {r.rows} rows · {r.unique} unique
                  </b>
                  {r.scope_counts && (
                    <p>
                      Directory checks at the requested dates ·{" "}
                      {Object.entries(r.scope_counts)
                        .map(([key, value]) => key + " " + value)
                        .join(" · ")}
                    </p>
                  )}
                  {r.matched === false && (
                    <p className="desk-warning">
                      Requested site and external ID missing. Check both identifiers.
                    </p>
                  )}
                  <p>
                    SHA-256 · <code>{r.file_sha256}</code>
                  </p>
                  {!frozen && (
                    <button
                      type="button"
                      className="btn sm ghost"
                      disabled={locked || !!selected}
                      onClick={() => detach(name)}
                    >
                      Detach {labels[name].toLowerCase()}
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {!frozen && (
              <small>
                Detach to keep the values as editable assumptions. Earlier saved versions retain their files.
              </small>
            )}
          </>
        )}
      </div>
    </details>
  );
}
