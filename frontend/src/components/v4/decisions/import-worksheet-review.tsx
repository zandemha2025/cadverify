import { useState } from "react";
import { DownloadFile, Field, Problem, Waiting } from "./components";
import { useRead } from "./data";
import { stamp } from "./domain";
import { isPracticeWorksheet, stock, pairs, type Sheet } from "./import-worksheet-model";

type Props = { id: string; open: (id: string) => void; correct: (sheet: Sheet) => void };
const pageSize = 20;

function quantity(n: number | string | undefined, unit: string) {
  if (n == null) return "Unknown";
  return `${n} ${unit}${n === 1 || n === "1" ? "" : "s"}`;
}

export function WorksheetReview({ id, open, correct }: Props) {
  const api = "/imports/worksheets/" + id;
  const request = useRead<Sheet>(api);
  const [offset, page] = useState(0);
  const [filter, show] = useState("all");
  const [search, type] = useState("");
  const record = request.data;
  if (request.loading) return <Waiting />;
  if (!record) return <Problem error={request.error} retry={request.retry} />;
  const { evidence, evidence_sha256, next_id } = record;
  const { policy, summary, rows } = evidence;
  const inventory = policy.kind === "stock";
  const labels: Record<string, string> = inventory ? stock : pairs;
  const rejected = rows.filter((r) => r.reason).length;
  const visible = rows.filter(
    (r) =>
      (filter === "all" || (filter === "errors" ? r.reason : !!r.result?.gap)) &&
      (!search || Object.values(r.fields).some((v) => v.toLowerCase().includes(search.toLowerCase()))),
  );
  return (
    <div className="desk-stack">
      <section className="desk-panel desk-stack">
        <small dir="auto">
          {isPracticeWorksheet(record) ? "Fictional sample" : "Unverified worksheet"} · Data as of {policy.as_of}
        </small>
        <h2 dir="auto">{policy.label}</h2>
        {next_id && (
          <p dir="auto" className="desk-warning">
            Historical result. A correction follows this version.
          </p>
        )}
        {!summary ? (
          <p dir="auto" className="desk-warning" role="alert">
            Correct {rejected} of {quantity(rows.length, "row")}. No overall result is available. Check the rejected
            lines and upload the complete corrected sheet.
          </p>
        ) : inventory ? (
          <>
            <h3 dir="auto">
              Stock shortages on {summary.short_lines} of {quantity(rows.length, "line")}.
            </h3>
            <p dir="auto">
              Available pieces equal pieces on hand minus reservations. A gap means additional demand exceeds
              availability. Check counts and pending receipts before ordering.
            </p>
            {!!summary.excess_reservations && (
              <p dir="auto" className="desk-warning">
                Reservations exceed stock on {quantity(summary.excess_reservations, "line")}. Reconcile these counts
                first.
              </p>
            )}
          </>
        ) : (
          <>
            <h3 dir="auto">
              {quantity(summary.required_pairs, "usable pair")}{" "}
              {summary.required_pairs === 1 ? "requires" : "require"} {quantity(summary.starts, "start")}.
            </h3>
            <p dir="auto">
              {summary.short_starts == null
                ? "Capacity is unknown. Add a shared start limit to test it."
                : summary.short_starts
                  ? "The shared limit of " +
                    policy.capacity +
                    " is short by " +
                    quantity(summary.short_starts, "start") +
                    "."
                  : "The starts fit the shared limit of " + policy.capacity + "."}
            </p>
            <p dir="auto">
              Divide pairs by yield and round up for each size. Check fixture life, hours and site approval
              separately.
            </p>
          </>
        )}
        <p dir="auto">
          This check covers the supplied rows only. It cannot authorize a purchase, a transfer or a shipment.
        </p>
        <div className="desk-actions">
          {policy.previous && (
            <button className="btn sm" onClick={() => open(policy.previous!)}>
              Previous worksheet
            </button>
          )}
          {next_id ? (
            <button className="btn ink" onClick={() => open(next_id)}>
              Open correction
            </button>
          ) : (
            <button className="btn sm" onClick={() => correct(record)}>
              Check a corrected file
            </button>
          )}
          <DownloadFile path={api + "/evidence?digest=" + evidence_sha256} label="Download evidence" />
        </div>
      </section>
      <details className="desk-panel desk-fold">
        <summary>Sources and offline checks</summary>
        <p dir="auto">
          Checked {stamp(record.created_at)} · User {record.actor} · Method v{evidence.version}
        </p>
        <p dir="auto">
          Header line {policy.header} · {policy.delimiter} separator ·{" "}
          {policy.numbers === "plain"
            ? "digits only"
            : policy.numbers === "period"
              ? "decimal point"
              : "decimal comma"}{" "}
          · {evidence.blank_rows} blank rows skipped
        </p>
        <ul>
          {Object.entries(policy.mapping).map(([key, header]) => (
            <li key={key}>
              {labels[key]} ← <bdi>{header}</bdi>
            </li>
          ))}
        </ul>
        {policy.unit_confirmed && (
          <p dir="auto">All rows assumed to count individual {inventory ? "pieces" : "pairs"}.</p>
        )}
        {policy.single_site && (
          <p dir="auto">
            Site for every row · <bdi>{policy.single_site}</bdi>
          </p>
        )}
        {policy.reservations_excluded && <p dir="auto">Assumed no further reservations to subtract.</p>}
        {policy.assumed_yield != null && <p dir="auto">Shared yield assumption · {policy.assumed_yield}%</p>}
        {evidence.ignored.length > 0 && (
          <p dir="auto">
            Excluded columns · <bdi>{evidence.ignored.join(", ")}</bdi>
          </p>
        )}
        <p dir="auto">
          The JSON contains selected values, assumptions, line numbers and results. Keep the original file separately.
          Compare each SHA-256 with the corresponding file. A match confirms the bytes only.
        </p>
        <p dir="auto">
          Source SHA-256 · <bdi>{evidence.file_sha256}</bdi>
        </p>
        <p dir="auto">
          Evidence SHA-256 · <bdi>{evidence_sha256}</bdi>
        </p>
        {policy.previous_sha256 && (
          <p dir="auto">
            Prior evidence SHA-256 · <bdi>{policy.previous_sha256}</bdi>
          </p>
        )}
      </details>
      <section className="desk-panel desk-stack">
        <h2>Source lines</h2>
        <div className="desk-grid">
          <Field label="Show lines">
            <select
              value={filter}
              onChange={(e) => {
                show(e.target.value);
                page(0);
              }}
            >
              <option value="all">All</option>
              <option value="errors">Rejected</option>
              {inventory && <option value="short">Shortages</option>}
            </select>
          </Field>
          <Field label="Find a source value">
            <input
              type="search"
              value={search}
              onChange={(e) => {
                type(e.target.value);
                page(0);
              }}
            />
          </Field>
        </div>
        <small role="status">{quantity(visible.length, "matching line")}</small>
        {visible.slice(offset, offset + pageSize).map((r) => {
          const f = r.fields;
          const v = r.values;
          return (
            <article key={r.line} className="desk-panel">
              <h3 dir="auto">
                Line {r.line}
                {[f.item, f.site ?? policy.single_site, f.size].filter(Boolean).map((s, i) => (
                  <span key={i}>
                    {" "}
                    · <bdi>{s}</bdi>
                  </span>
                ))}
              </h3>
              {r.reason ? (
                <p dir="auto" className="desk-warning">
                  {r.reason}
                </p>
              ) : inventory ? (
                <p dir="auto">
                  {v.on_hand} on hand − {v.reserved} reserved = {r.result?.available} available. Demand {v.demand}.{" "}
                  <strong>
                    {r.result?.gap === 0 ? "No shortage." : quantity(r.result?.gap, "piece") + " short."}
                  </strong>
                </p>
              ) : (
                <p dir="auto">
                  {quantity(v.demand, "pair")} at {v.yield_percent}% yield ·{" "}
                  <strong>{quantity(r.result?.starts, "start")}.</strong>
                </p>
              )}
              <details className="desk-fold">
                <summary>Source values and row hash</summary>
                {Object.entries(f).map(([key, value]) => (
                  <p key={key}>
                    <bdi>{policy.mapping[key]}</bdi> · <bdi>{value || "Blank"}</bdi>
                  </p>
                ))}
                <small dir="auto">
                  Parsed row SHA-256 · <bdi>{r.row_sha256}</bdi>
                </small>
              </details>
            </article>
          );
        })}
        {visible.length > pageSize && (
          <div className="desk-actions">
            <button className="btn sm" disabled={!offset} onClick={() => page(offset - pageSize)}>
              Previous lines
            </button>
            <span>Page {1 + offset / pageSize}</span>
            <button
              className="btn sm"
              disabled={offset + pageSize >= visible.length}
              onClick={() => page(offset + pageSize)}
            >
              Next lines
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
