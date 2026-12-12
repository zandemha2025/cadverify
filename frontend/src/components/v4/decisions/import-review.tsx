"use client";

import { useState } from "react";
import { Badge, Field, Problem, Waiting } from "./components";
import { submit, useOperation, useRead } from "./data";
import { stamp, titleCase } from "./domain";
import { Facts, SourceData } from "./facts";
import { batchState, labels, pageCount, type Batch, type Line, type Snapshot } from "./import-model";
import { Simulation } from "./import-simulation";

const pageSize = 12;
const outcomes = {
  sap: "Orders, receipts and reversals",
  windchill: "Usage and effectivity",
  teamcenter: "Structure and datasets",
  mes: "Operation durations",
  sourcing: "Quotes and exclusions",
  quality: "Lot holds",
};

export function RowReview({ data }: { data: Snapshot }) {
  const [status, filter] = useState(data.counts.rejected ? "rejected" : "");
  const [offset, move] = useState(0);
  const count = pageCount(data.counts, status);
  const query = "?limit=" + pageSize + "&offset=" + offset + (status ? "&status=" + status : "");
  const result = useRead<{ rows: Line[] }>("/imports/" + data.id + "/rows" + query);
  return (
    <section className="desk-panel desk-stack">
      <div className="desk-spread">
        <h2>Source rows</h2>
        <Field label="Show rows">
          <select
            value={status}
            onChange={(e) => {
              filter(e.target.value);
              move(0);
            }}
          >
            {["", "rejected", "accepted", "unchanged", "duplicate"].map((key) => (
              <option key={key} value={key}>
                {key ? titleCase(key) : "All"} ({pageCount(data.counts, key)})
              </option>
            ))}
          </select>
        </Field>
      </div>
      {result.loading && <Waiting label="Loading rows…" />}
      <Problem error={result.error} retry={result.retry} />
      {result.data && (
        <>
          <div className="desk-spread">
            <p role="status">
              {count ? offset + 1 + "–" + (offset + result.data.rows.length) + " of " + count : "No matching rows"}
            </p>
            {count > pageSize && (
              <div className="desk-actions">
                <button className="btn sm" disabled={offset === 0} onClick={() => move(offset - pageSize)}>
                  Previous rows
                </button>
                <button
                  className="btn sm"
                  disabled={offset + pageSize >= count}
                  onClick={() => move(offset + pageSize)}
                >
                  Next rows
                </button>
              </div>
            )}
          </div>
          {result.data.rows.map((row) => (
            <details key={row.row} className="desk-fold">
              <summary>
                Row {row.row} · <bdi>{row.key || "Missing key"}</bdi> ·{" "}
                {row.revision ? "Revision " + row.revision : "Missing revision"} · {titleCase(row.status)}
                {row.reason && <span className="desk-sub">{row.reason}</span>}
              </summary>
              <Facts
                values={{
                  ...row.normalized,
                  received: stamp(row.received_at),
                  row_sha256: row.digest || "Unavailable",
                }}
              />
            </details>
          ))}
        </>
      )}
    </section>
  );
}

function Reconciliation({ data: d }: { data: Snapshot }) {
  const { counts, settings, summary } = d;
  return (
    <section className="desk-panel desk-stack">
      <div className="desk-spread">
        <h2>Reconciliation</h2>
        <Badge status={batchState(d)} />
      </div>
      <p>
        Exported <bdi dir="ltr">{stamp(d.as_of)}</bdi> · {d.complete ? "Complete export" : "Partial export"} · Valid
        for {settings.freshness_hours} hours
      </p>
      <Facts
        values={{
          expected: settings.expected_rows,
          received: counts.received,
          accepted: counts.accepted,
          unchanged: counts.unchanged - counts.duplicates,
          duplicates: counts.duplicates,
          rejected: counts.rejected,
          last_complete_import: d.last_complete ? stamp(d.last_complete) : "None",
          uploaded_by: d.actor,
        }}
      />
      {(!d.fresh || d.issues.length > 0 || counts.rejected > 0 || (d.status === "ready" && !d.publishable)) && (
        <div className="desk-warning" role="alert">
          {!d.fresh && <p>The export is out of date or a linked use has changed. Preview a current file.</p>}
          {d.status === "ready" && d.fresh && !d.publishable && (
            <p>A newer snapshot is active. Check the export against the current records.</p>
          )}
          {d.issues.length > 0 && (
            <ul>
              {d.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          )}
          {counts.rejected > 0 && (
            <p>Correct the rejected records shown under Source rows and preview the file again.</p>
          )}
        </div>
      )}
      {d.totals_by_currency_unit.length > 0 && (
        <>
          <h3>Totals in source units</h3>
          <ul className="desk-stack">
            {d.totals_by_currency_unit.map(({ kind, currency, quantity, unit, amount }) => (
              <li key={[kind, currency, unit].join(":")} className="desk-spread">
                <span>{titleCase(kind)}</span>
                <strong dir="ltr">
                  {quantity} {unit}
                  {currency && amount !== null ? " · " + amount + " " + currency : ""}
                </strong>
              </li>
            ))}
          </ul>
          {Object.keys(settings.quantity_totals).length === 0 &&
            Object.keys(settings.currency_totals).length === 0 && (
              <p>Source control totals were omitted. Compare these figures to the export before publication.</p>
            )}
        </>
      )}
      <h3>{outcomes[d.source]}</h3>
      {Object.keys(summary).length ? <Facts values={summary} /> : <p>No result for these records.</p>}
      {d.source === "quality" && <p>This report cannot release a lot. Use the quality record for disposition.</p>}
      <details className="desk-fold">
        <summary>File identity and settings</summary>
        <Facts
          values={{
            batch_id: d.id,
            cursor: d.cursor,
            created: stamp(d.created_at),
            published: d.published_at ? stamp(d.published_at) : "Never",
            schema_version: 1,
            ...settings,
            file_sha256: d.file_sha256,
            preview_digest: d.digest,
            snapshot_digest: d.snapshot_hash ?? "Pending",
          }}
        />
      </details>
      <SourceData value={summary} label="Exact reconciliation report" />
    </section>
  );
}

function Publication({ data, actor, done }: { data: Snapshot; actor: number; done: (message: string) => void }) {
  const [confirm, ask] = useState(false);
  const [reason, note] = useState("");
  const op = useOperation();
  const restore = data.can_restore;
  if (!restore && !data.publishable) return null;
  if (data.publishable && data.independent_quality_review && data.actor === actor)
    return (
      <p className="desk-warning">
        This correction removes a quality hold. A different administrator with quality authority must review and
        publish it.
      </p>
    );
  const name = restore ? "Restore previous snapshot" : "Publish snapshot";
  return (
    <section className="desk-panel desk-stack">
      <h2>{restore ? "Rollback" : "Publication"}</h2>
      <p>
        {restore
          ? "Restore the preceding snapshot and keep the full import history."
          : "Publishing makes this the current " +
            labels[data.source] +
            " snapshot in this organization. Linked decisions will use its data."}{" "}
        No change goes to {data.source === "sap" ? "SAP" : "the source system"}.
      </p>
      {data.publishable && data.independent_quality_review && (
        <p className="desk-warning">
          You are reviewing a correction that removes a quality hold. Check the scoped disposition before you publish.
        </p>
      )}
      {restore && (
        <Field label="Reason for rollback">
          <input
            maxLength={160}
            value={reason}
            disabled={op.busy}
            onChange={(e) => {
              note(e.target.value);
              ask(false);
            }}
          />
        </Field>
      )}
      <label className="desk-check">
        <input checked={confirm} disabled={op.busy} type="checkbox" onChange={(e) => ask(e.target.checked)} />
        {restore
          ? "I checked the prior snapshot and its effect on linked records."
          : "I checked the source, counts, totals and revisions for this organization."}
      </label>
      <Problem error={op.error} />
      <div className="desk-actions">
        <button
          className="btn ink"
          disabled={op.busy || !confirm || (restore && !reason.trim())}
          onClick={() => {
            const endpoint = "/imports/" + data.id + (restore ? "/restore" : "/publish");
            void op.run(
              () =>
                submit<Batch & { applied?: number }>(endpoint, {
                  digest: data.digest,
                  ...(restore ? { reason } : {}),
                }),
              (result) => {
                ask(false);
                note("");
                done(
                  restore
                    ? "Restored the previous snapshot."
                    : "Published in ScaleCAD. Rows applied · " + result.applied,
                );
              },
            );
          }}
        >
          {op.busy ? "Saving…" : name}
        </button>
      </div>
    </section>
  );
}

export function ImportReview({ id, actor, onChange }: { id: string; actor: number; onChange: () => void }) {
  const result = useRead<Snapshot>("/imports/" + id);
  const [notice, notify] = useState("");
  const data = result.data;
  if (result.loading) return <Waiting label="Checking the snapshot…" />;
  if (!data) return <Problem error={result.error} retry={result.retry} />;
  return (
    <div className="desk-stack">
      <div className="desk-spread">
        <h2>
          {labels[data.source]} · <bdi>{data.cursor}</bdi>
        </h2>
        <button
          type="button"
          className="btn sm"
          onClick={() => {
            notify("");
            result.retry();
          }}
        >
          Refresh snapshot
        </button>
      </div>
      {notice && (
        <p role="status" className="desk-note">
          {notice}
        </p>
      )}
      <Reconciliation data={data} />
      <Publication
        data={data}
        actor={actor}
        done={(message) => {
          notify(message);
          result.retry();
          onChange();
        }}
      />
      {data.simulation && (
        <Simulation snapshot={data} simulation={data.simulation} actor={actor} refresh={result.revalidate} />
      )}
      <RowReview data={data} />
    </div>
  );
}
