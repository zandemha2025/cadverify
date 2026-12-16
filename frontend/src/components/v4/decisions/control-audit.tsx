"use client";

import { useState } from "react";
import { stamp, titleCase } from "./domain";
import { Field, Problem, Save, Waiting } from "./components";
import { useOperation, useRead } from "./data";
import { bytes, download, Pager } from "./control-files";
import type { Context } from "./control-model";

type AuditEvent = {
  id: string;
  action: string;
  actor_type: string;
  result: string;
  reason: string;
  utc: string;
  principal: string;
  digest: string;
  resource: string;
  correlation: string;
  revision: number | null;
  policy_version: number;
};
type Batch = { id: string; digest: string; events: AuditEvent[]; acknowledged_at: string | null };
type Receipt = Omit<Batch, "events"> & {
  count: number;
  created_at: string;
  requested_by: string;
  acknowledged_by: string | null;
};
type Monitor = {
  items: AuditEvent[];
  counts: { recorded: number; acknowledged: number; pending: number; queued: number };
  deliveries: Receipt[];
  delivery: { id: string; acknowledged: boolean } | null;
  has_more: boolean;
};

function eventCount(count: number) {
  return count + (count === 1 ? " event" : " events");
}

function jsonBlob(result: Batch) {
  return new Blob([JSON.stringify(result, null, 2)], { type: "application/json" });
}

async function identical(copy: File, expected: Blob) {
  if (copy.size !== expected.size) return false;
  const a = new Uint8Array(await copy.arrayBuffer());
  const b = new Uint8Array(await expected.arrayBuffer());
  return a.every((byte, i) => byte === b[i]);
}

function Manifest({ batch }: { batch: Batch }) {
  const groups = new Map<string, string[]>();
  for (const event of batch.events) {
    const key = event.action + " · " + event.result;
    const ids = groups.get(key) ?? [];
    ids.push(event.id);
    groups.set(key, ids);
  }
  return (
    <details className="desk-fold">
      <summary>Review actions in this delivery</summary>
      <p>Match each recorded action to its event IDs. Use Find event ID below to inspect one record.</p>
      {Array.from(groups, ([name, ids]) => (
        <details className="desk-fold" key={name}>
          <summary>
            {name} · {eventCount(ids.length)}
          </summary>
          <ul className="desk-list">
            {ids.map((id) => (
              <li key={id}>
                <code dir="ltr">{id}</code>
              </li>
            ))}
          </ul>
        </details>
      ))}
    </details>
  );
}

function Delivery({ ctx, batch, back }: { ctx: Context; batch: Batch; back: () => void }) {
  const op = useOperation();
  const [downloaded, mark] = useState(false);
  const [comparison, report] = useState<"none" | "checking" | "match" | "different">("none");
  const endpoint = ctx.path("/audit/export");
  const command = { expected_version: ctx.policy.version, command_id: batch.id };
  const ready = comparison === "match" || (comparison === "none" && (downloaded || !batch.events.length));
  function csv() {
    return bytes(op.resource(endpoint), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...command, format: "csv" }),
    });
  }
  function save(blob: Blob, extension: string) {
    download(blob, "events-" + batch.id + "." + extension);
    mark(true);
  }
  function compare(file: File) {
    report("checking");
    void op.run(
      async () => {
        if (file.name.toLowerCase().endsWith(".csv")) return identical(file, await csv());
        if (await identical(file, jsonBlob(batch))) return true;
        // A copy downloaded before acknowledgement lacks the later confirmation timestamp.
        return (
          Boolean(batch.acknowledged_at) && identical(file, jsonBlob({ ...batch, acknowledged_at: null }))
        );
      },
      (same) => report(same ? "match" : "different"),
    );
  }
  return (
    <>
      <p role="status">{eventCount(batch.events.length)} · Delivery digest</p>
      <code dir="ltr">{batch.digest}</code>
      <Manifest batch={batch} />
      <div className="desk-actions">
        <button className="btn" disabled={op.busy} onClick={() => save(jsonBlob(batch), "json")}>
          Download JSON
        </button>
        <button
          className="btn"
          disabled={op.busy}
          onClick={() => void op.run(csv, (blob) => save(blob, "csv"))}
        >
          Download CSV
        </button>
        {batch.acknowledged_at && (
          <button className="btn" disabled={op.busy} onClick={back}>
            Back to current delivery
          </button>
        )}
      </div>
      <Field
        label="Compare returned file"
        hint="Optional. Choose an unchanged JSON or CSV download from the destination. Your file stays in this browser."
      >
        <input
          type="file"
          accept=".json,.csv"
          disabled={op.busy}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) compare(file);
          }}
        />
      </Field>
      {comparison === "checking" && op.busy && <Waiting label="Comparing file contents…" />}
      {comparison === "different" && (
        <p role="alert" className="desk-warning">
          File differs from this delivery. Compare the original file before confirming receipt.
        </p>
      )}
      {comparison === "match" && (
        <p role="status" className="desk-note">
          File matches this delivery byte for byte. Confirm the destination separately.
        </p>
      )}
      {batch.acknowledged_at ? (
        <p>This delivery has been acknowledged.</p>
      ) : (
        <form
          className="desk-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!ready) return;
            void op.run(
              () => op.submit<Batch>(endpoint, { ...command, acknowledge: batch.digest }),
              () => ctx.done("Audit delivery acknowledged."),
            );
          }}
        >
          <label className="desk-check">
            <input key={comparison} type="checkbox" required disabled={!ready || op.busy} />I verified receipt
            of this batch in the intended destination.
          </label>
          <Save busy={op.busy} disabled={!ready} label="Acknowledge receipt" />
        </form>
      )}
      <Problem error={op.error} />
    </>
  );
}

function Reference({ name, value }: { name: string; value: string }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>
        <code dir="ltr">{value}</code>
      </dd>
    </div>
  );
}

function Export({
  ctx,
  monitor,
  reload,
  offset,
  page,
}: {
  ctx: Context;
  monitor: Monitor;
  reload: () => void;
  offset: number;
  page: (n: number) => void;
}) {
  const op = useOperation();
  const [batch, setBatch] = useState<Batch | null>(null);
  const due = monitor.deliveries.find((row) => !row.acknowledged_at) ?? ctx.admin.pending;
  const command = { expected_version: ctx.policy.version };
  const endpoint = ctx.path("/audit/export");
  function prepare(id?: string) {
    const complete = (result: Batch) => {
      setBatch(result);
      reload();
    };
    if (id) void op.run(() => op.submit<Batch>(endpoint, { ...command, command_id: id }), complete);
    else void op.send<Batch>(endpoint, command, complete);
  }
  const { recorded, pending, acknowledged, queued } = monitor.counts;
  return (
    <>
      <section className="desk-panel">
        <h2>Audit export</h2>
        <p>
          Each delivery contains up to 500 events. Recover a pending delivery before starting the next one.
        </p>
        <p>
          <b>{eventCount(recorded)} recorded</b> · {queued} queued · {pending} pending receipt ·{" "}
          {acknowledged} acknowledged
        </p>
        {!batch && due && (
          <p className="desk-note">
            Pending batch · {eventCount(due.count)} · {stamp(due.created_at)}
          </p>
        )}
        {batch ? (
          <Delivery key={batch.id} ctx={ctx} batch={batch} back={() => setBatch(null)} />
        ) : due || queued ? (
          <button className="btn" disabled={op.busy} onClick={() => prepare(due?.id)}>
            {due ? "Recover pending export" : "Prepare export"}
          </button>
        ) : (
          <p className="desk-note">No events waiting for delivery.</p>
        )}
        <Problem error={op.error} />
        {op.error?.status === 0 && (
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              op.clear();
              reload();
            }}
          >
            Check for pending delivery
          </button>
        )}
      </section>
      {!!monitor.deliveries.length && (
        <section className="desk-panel">
          <h2>Delivery history</h2>
          <p>
            An acknowledgment records a customer administrator’s confirmation. It does not prove that a
            monitoring system retained a file.
          </p>
          {monitor.deliveries.map((row) => (
            <details key={row.id} className="desk-fold">
              <summary>
                {row.acknowledged_at ? "Acknowledged" : "Pending receipt"} · {eventCount(row.count)} ·{" "}
                {stamp(row.created_at)}
              </summary>
              <dl className="desk-facts">
                <Reference name="Delivery ID" value={row.id} />
                <Reference name="Prepared by" value={row.requested_by} />
                {row.acknowledged_at && (
                  <>
                    <Reference name="Acknowledged by" value={row.acknowledged_by ?? "Unavailable"} />
                    <div>
                      <dt>Confirmed</dt>
                      <dd>{stamp(row.acknowledged_at)}</dd>
                    </div>
                  </>
                )}
                <Reference name="Delivery digest" value={row.digest} />
              </dl>
              {row.acknowledged_at && !batch && (
                <button className="btn sm" disabled={op.busy} onClick={() => prepare(row.id)}>
                  Reopen delivery
                </button>
              )}
            </details>
          ))}
          <Pager offset={offset} more={monitor.has_more} page={page} />
        </section>
      )}
    </>
  );
}

function Activity({ ctx, recent }: { ctx: Context; recent: AuditEvent[] }) {
  const [typed, edit] = useState("");
  const [search, find] = useState("");
  const valid = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(search);
  const result = useRead<Monitor>(valid ? ctx.path("/audit?event_id=" + search) : null);
  const rows = search ? (valid ? result.data?.items : []) : recent;
  const delivery = result.data?.delivery;
  return (
    <section className="desk-panel">
      <h2>Recent activity</h2>
      <p>
        Up to 100 recent control events. Search the full history with an event ID from the export. Actor and
        resource references are pseudonyms. File access authorizes a transfer without confirming completion.
      </p>
      <Field label="Find event ID">
        <input
          type="text"
          dir="ltr"
          autoComplete="off"
          value={typed}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") find(typed.trim().toUpperCase());
          }}
        />
      </Field>
      <div className="desk-actions">
        <button className="btn sm" disabled={!typed.trim()} onClick={() => find(typed.trim().toUpperCase())}>
          Find event
        </button>
        {(typed || search) && (
          <button
            className="btn sm"
            onClick={() => {
              edit("");
              find("");
            }}
          >
            Clear search
          </button>
        )}
      </div>
      {search && !valid && (
        <p className="desk-warning" role="alert">
          Use the 26 characters in the event ID column.
        </p>
      )}
      {result.loading && <Waiting />}
      <Problem error={result.error} retry={result.retry} />
      {rows && !rows.length && (valid || !search) && (
        <p>{search ? "No matching event in this organization." : "No events recorded."}</p>
      )}
      {valid && !!rows?.length && (
        <p className="desk-note">
          {delivery ? (
            <>
              {delivery.acknowledged ? "Acknowledged" : "Pending receipt"} ·{" "}
              <code dir="ltr">{delivery.id}</code>
            </>
          ) : (
            "Queued for delivery"
          )}
        </p>
      )}
      {rows?.map((event) => (
        <details key={event.id + search} className="desk-fold" open={!!search || undefined}>
          <summary>
            {titleCase(event.action.replaceAll(".", " "))} · {titleCase(event.result)} ·{" "}
            <time dateTime={event.utc} dir="ltr">
              {stamp(event.utc)}
            </time>
          </summary>
          <p>
            {titleCase(event.reason)} · Policy {event.policy_version} · Revision{" "}
            {event.revision ?? "unrecorded"}
          </p>
          <dl className="desk-facts">
            <Reference name="Event ID" value={event.id} />
            <Reference name={"Actor · " + titleCase(event.actor_type)} value={event.principal} />
            <Reference name="Resource" value={event.resource} />
            <Reference name="Correlation ID" value={event.correlation} />
            <Reference name="Time in UTC" value={event.utc} />
            <Reference name="Event digest" value={event.digest} />
          </dl>
        </details>
      ))}
    </section>
  );
}

export function Audit(ctx: Context) {
  const [offset, page] = useState(0);
  const stream = useRead<Monitor>(ctx.path("/audit?limit=100&offset=" + offset));
  return (
    <>
      <Problem error={stream.error} retry={stream.retry} />
      {stream.loading && <Waiting />}
      {stream.data && (
        <>
          {ctx.policy.version > 0 && stream.data.counts && (
            <Export ctx={ctx} monitor={stream.data} reload={stream.revalidate} offset={offset} page={page} />
          )}
          <Activity ctx={ctx} recent={stream.data.items} />
        </>
      )}
    </>
  );
}
