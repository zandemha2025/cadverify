"use client";

import { useState } from "react";
import { Badge, Field, Problem, Waiting } from "./components";
import { useOperation, useRead } from "./data";
import { stamp, titleCase } from "./domain";
import { Facts, SourceData } from "./facts";
import { batchState, labels, pageCount, resultUnknown, type Batch, type Line, type Snapshot } from "./import-model";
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
                  ...(row.original_unit ? { original_unit: row.original_unit } : {}),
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

// PostgreSQL returns JSON object keys by storage order. Group the terms a buyer compares.
const offerFields = [
  "key", "site", "parent",
  "quantity", "unit", "active",
  "unit_price", "lot_charge", "tooling",
  "total", "currency",
];

function SourceFindings({ data }: { data: Snapshot }) {
  const [count, expand] = useState(8);
  const { summary } = data;
  if (!Object.keys(summary).length) return <p>No result for these records.</p>;
  const entries = summary.held_inspections ?? summary.orders ?? summary.offers ?? summary.resources;
  if (!Array.isArray(entries)) return <Facts values={summary} />;
  return (
    <>
      {data.source === "sourcing" && (
        <p>
          {data.training ? (
            <strong>Practice quotes only. These prices are fictional. </strong>
          ) : (
            <strong>Imported prices. ScaleCAD has not verified the supplier or the quote. </strong>
          )}
          {!data.fresh || data.status === "blocked" || (!data.active && !data.publishable)
            ? "Preview a current export before comparing these prices."
            : summary.comparable_terms
              ? "The active offers matched on the requirements supplied at export. Confirm any missing terms and current validity."
              : "These offers cannot be compared yet. Check supplier sites, dates, program, material, configuration, volumes, finish and delivery terms in Source rows."}{" "}
          Each offer total includes quantity times unit price, lot charges and tooling. This import cannot award
          an order.
        </p>
      )}
      {data.source === "quality" && (
        <p>
          These results show the inspection record at export. A temporary deviation needs independent review and
          expires on the date in the source.
        </p>
      )}
      {!entries.length && (
        <p>{data.source === "quality" ? "No inspection holds in this export." : "No matching records."}</p>
      )}
      <ul className="desk-list">
        {entries.slice(0, count).map((entry, index) => {
          const { lot, reason, site_id, source_key, usage_id, usage_version, free_epoch_min, ...details } = entry;
          const facts = data.source === "sourcing"
            ? offerFields.map((key) => [key, details[key]])
            : Object.entries(details);
          return (
            <li key={index}>
              {data.source === "quality" && (
                <>
                  <strong>
                    Lot <bdi>{lot}</bdi> · <bdi>{site_id}</bdi>
                  </strong>
                  <p className="desk-warning">
                    {reason} · <bdi>{source_key}</bdi>
                  </p>
                  {usage_id && (
                    <p>
                      Use <bdi>{usage_id}</bdi> · v{usage_version}
                    </p>
                  )}
                </>
              )}
              <Facts values={Object.fromEntries(facts.filter(([, value]) => value != null))} />
              {free_epoch_min && <SourceData label="Available windows in UTC minutes" value={free_epoch_min} />}
            </li>
          );
        })}
      </ul>
      {count < entries.length && (
        <button className="btn sm" onClick={() => expand(count + 8)}>
          Show more results ({entries.length - count} remaining)
        </button>
      )}
    </>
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
      {d.training && (
        <p className="desk-warning">
          <strong>Fictional sample.</strong> These records demonstrate the workflow. Keep them out of purchasing,
          costing and release decisions.
        </p>
      )}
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
          linked_uses: d.linked_usages,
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
          {d.source === "sourcing" ? (
            <>
              <h3>Quote file control totals</h3>
              <p>
                These totals combine quantities and line prices across alternative offers. They exclude lot charges
                and tooling. Compare individual offers below.
              </p>
            </>
          ) : (
            <h3>Totals in source units</h3>
          )}
          <ul className="desk-stack">
            {d.totals_by_currency_unit.map(({ kind, currency, quantity, unit, amount }) => (
              <li key={[kind, currency, unit].join(":")} className="desk-spread">
                <span>{titleCase(kind)}</span>
                <strong dir="ltr">
                  {quantity} {unit}
                  {currency &&
                    (amount !== null ? " · " + amount + " " + currency : " · Missing price in " + currency)}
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
      <SourceFindings data={d} />
      {d.source === "quality" && <p>This report cannot release a lot. Use the quality record for disposition.</p>}
      {d.lineage && Object.keys(d.lineage).length > 0 && (
        <details className="desk-fold">
          <summary>Linked planning records</summary>
          <p>A change to a linked row or one of its dependencies can reopen review for that use.</p>
          {Object.entries(d.lineage).map(([usage, scope]) => (
            <Facts
              key={usage}
              values={{
                use: usage,
                linked_rows: scope.linked_rows,
                dependencies: scope.dependency_rows,
                mapping_version: settings.mapping_version,
                valid_from: scope.valid_from ? stamp(scope.valid_from) : "No start specified",
                valid_until: scope.valid_until ? stamp(scope.valid_until) : "No end specified",
                source_scope_sha256: scope.snapshot_hash,
              }}
            />
          ))}
        </details>
      )}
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
            staged_rows_sha256: d.staged_sha256,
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
  if (op.error?.status === 409)
    return (
      <p className="desk-warning" role="alert">
        {op.error.message} Select Refresh snapshot and check the active version before trying again.
      </p>
    );
  if (resultUnknown(op.error?.status))
    return (
      <p className="desk-warning" role="alert">
        The server did not confirm this change. Select Refresh snapshot to check the active version before trying
        again.
      </p>
    );
  return (
    <section className="desk-panel desk-stack">
      <h2>{restore ? "Rollback" : "Publication"}</h2>
      <p>
        {restore
          ? "Restore the preceding snapshot and keep the full import history."
          : data.training
            ? "Publish this practice snapshot in the local sandbox. Linked exercises will use fictional records."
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
                op.submit<Batch & { applied?: number }>(endpoint, {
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
