"use client";

import { useState } from "react";
import Link from "next/link";
import { R } from "../routes";
import { stamp, titleCase } from "./domain";
import { Field, Problem, Save, Waiting } from "./components";
import { useOperation, useRead } from "./data";
import { bytes, download, Pager } from "./control-files";
import type { Context, Page } from "./control-model";

type SupportGrant = {
  id: string;
  usage_id: string;
  version: number;
  program: string;
  site: string;
  occurrence: string;
  user_id: number;
  label: string | null;
  grantor: number;
  reason: string;
  from: string;
  until: string | null;
  state: string;
  revoked_at: string | null;
};
type AuditEvent = {
  id: string;
  action: string;
  result: string;
  reason: string;
  utc: string;
  principal: string;
  digest: string;
  resource: string;
  policy_version: number;
};
type Batch = { id: string; digest: string; events: AuditEvent[]; acknowledged_at: string | null };

function SupportRow({ grant, ctx }: { grant: SupportGrant; ctx: Context }) {
  const op = useOperation();
  return (
    <article className="desk-event">
      <h3 dir="auto">
        {grant.program} · {grant.site} · {grant.occurrence}
      </h3>
      <p dir="auto">
        {grant.label || "Member"} · {grant.user_id}
      </p>
      <p>
        Read only · {titleCase(grant.state)} · Granted by member {grant.grantor}
      </p>
      <p dir="auto">{grant.reason}</p>
      <small>
        <time dateTime={grant.from} dir="ltr">
          {stamp(grant.from)}
        </time>{" "}
        to{" "}
        {grant.until ? (
          <time dateTime={grant.until} dir="ltr">
            {stamp(grant.until)}
          </time>
        ) : (
          "unknown"
        )}
      </small>
      {grant.revoked_at && (
        <small>
          Revoked{" "}
          <time dateTime={grant.revoked_at} dir="ltr">
            {stamp(grant.revoked_at)}
          </time>
        </small>
      )}
      {["active", "scheduled", "inactive"].includes(grant.state) && (
        <details className="desk-fold">
          <summary>Review revocation</summary>
          <form
            className="desk-form"
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              void op.send(
                "/usages/" +
                  encodeURIComponent(grant.usage_id) +
                  "/grants/" +
                  encodeURIComponent(grant.id) +
                  "/revoke",
                { reason: data.get("reason"), expected_version: grant.version },
                () => ctx.done("Support grant revoked."),
              );
            }}
          >
            <p>Revocation stops future access. It cannot recall a copy already downloaded.</p>
            <Field label="Revocation reason">
              <input required name="reason" maxLength={240} />
            </Field>
            <Problem error={op.error} />
            <Save label="Revoke support access" busy={op.busy} />
          </form>
        </details>
      )}
    </article>
  );
}

export function Support(ctx: Context) {
  const [offset, page] = useState(0);
  const rows = useRead<Page<SupportGrant>>(ctx.path("/access?offset=" + offset));
  return (
    <section className="desk-panel">
      <h2>Support access</h2>
      <p>
        Only grants on uses you administer appear here. Staff need an explicit read grant with a reason and an
        expiry within 24 hours. Each request also checks membership.
      </p>
      <div className="desk-actions">
        <Link href={R.queue}>Manage use permissions</Link>
        <Link href={R.sourcing}>Review supplier access</Link>
      </div>
      <Problem error={rows.error} retry={rows.retry} />
      {rows.loading && <Waiting />}
      {rows.data && !rows.data.items.length && <p>No support grants on this page.</p>}
      {rows.data?.items.map((row) => <SupportRow grant={row} key={row.id} ctx={ctx} />)}
      <Pager offset={offset} more={!!rows.data?.has_more} page={page} />
    </section>
  );
}

function Export({ ctx }: { ctx: Context }) {
  const op = useOperation();
  const [batch, setBatch] = useState<Batch | null>(null);
  const [downloaded, mark] = useState(false);
  const due = ctx.admin.pending;
  const command = { expected_version: ctx.policy.version };
  const endpoint = ctx.path("/audit/export");
  function prepare() {
    const complete = (result: Batch) => {
      setBatch(result);
      mark(false);
    };
    if (due) void op.run(() => op.submit<Batch>(endpoint, { ...command, command_id: due.id }), complete);
    else void op.send<Batch>(endpoint, command, complete);
  }
  function json(result: Batch) {
    download(
      new Blob([JSON.stringify(result, null, 2)], { type: "application/json" }),
      "events-" + result.id + ".json",
    );
    mark(true);
  }
  function csv(result: Batch) {
    void op.run(
      () =>
        bytes(op.resource(endpoint), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...command, command_id: result.id, format: "csv" }),
        }),
      (blob) => {
        download(blob, "events-" + result.id + ".csv");
        mark(true);
      },
    );
  }
  return (
    <section className="desk-panel">
      <h2>Audit export</h2>
      <p>
        Prepare up to 500 undelivered events. The organization can replay one pending batch until an
        administrator confirms receipt.
      </p>
      {!batch && due && (
        <p className="desk-note">
          Pending batch · {due.count} events ·{" "}
          <time dateTime={due.created_at} dir="ltr">
            {stamp(due.created_at)}
          </time>
        </p>
      )}
      {!batch ? (
        <button className="btn" disabled={op.busy || !ctx.policy.version} onClick={prepare}>
          {due ? "Recover pending export" : "Prepare export"}
        </button>
      ) : (
        <>
          <p role="status">{batch.events.length} events · Delivery digest</p>
          <code>{batch.digest}</code>
          <div className="desk-actions">
            <button className="btn" disabled={op.busy} onClick={() => json(batch)}>
              Download JSON
            </button>
            <button className="btn" disabled={op.busy} onClick={() => csv(batch)}>
              Download CSV
            </button>
          </div>
          {batch.acknowledged_at ? (
            <p>This delivery has been acknowledged.</p>
          ) : (
            <form
              className="desk-form"
              onSubmit={(e) => {
                e.preventDefault();
                void op.run(
                  () =>
                    op.submit<Batch>(endpoint, { ...command, command_id: batch.id, acknowledge: batch.digest }),
                  () => ctx.done("Audit delivery acknowledged."),
                );
              }}
            >
              <label className="desk-check">
                <input type="checkbox" required disabled={!downloaded && !!batch.events.length} />I verified
                receipt of this batch in the intended destination.
              </label>
              <Save
                busy={op.busy}
                disabled={!downloaded && !!batch.events.length}
                label="Acknowledge receipt"
              />
            </form>
          )}
        </>
      )}
      <Problem error={op.error} />
    </section>
  );
}

export function Audit(ctx: Context) {
  const events = useRead<{ items: AuditEvent[] }>(ctx.path("/audit?limit=100"));
  return (
    <>
      {ctx.policy.version > 0 && <Export ctx={ctx} />}
      <section className="desk-panel">
        <h2>Recent activity</h2>
        <p>Up to 100 recent control events. Actor and resource references are pseudonyms.</p>
        <Problem error={events.error} retry={events.retry} />
        {events.loading && <Waiting />}
        {events.data && !events.data.items.length && <p>No events recorded.</p>}
        {events.data?.items.map((event) => (
          <details key={event.id} className="desk-fold">
            <summary>
              {titleCase(event.action.replaceAll(".", " "))} · {titleCase(event.result)} ·{" "}
              <time dateTime={event.utc} dir="ltr">
                {stamp(event.utc)}
              </time>
            </summary>
            <p>
              {titleCase(event.reason)} · Policy {event.policy_version}
            </p>
            <dl className="desk-facts">
              <div>
                <dt>Actor</dt>
                <dd>
                  <code>{event.principal}</code>
                </dd>
              </div>
              <div>
                <dt>Resource</dt>
                <dd>
                  <code>{event.resource}</code>
                </dd>
              </div>
              <div>
                <dt>Event digest</dt>
                <dd>
                  <code>{event.digest}</code>
                </dd>
              </div>
            </dl>
          </details>
        ))}
      </section>
    </>
  );
}
