"use client";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { R } from "../routes";
import { Badge, Empty, Field, Problem, Save } from "./components";
import { useOperation } from "./data";
import { components, stamp, titleCase } from "./domain";
import {
  entryUrl,
  receiptUrl,
  registerPath,
  statuses,
  jobFields,
  stageFields,
  type Register,
  type Evidence,
} from "./evidence-model";
import { Facts, SourceData } from "./facts";
import { textField } from "./sourcing-model";

export function Records({ list }: { list: Register }) {
  const [term, search] = useState("");
  const [status, filter] = useState("");
  const [limit, show] = useState(25);
  if (!list.records.length)
    return (
      <Empty title="No source lines in your scope">
        <p>
          Start with a verified order or an approved drawing. If no commercial data is available, use a test line
          to rehearse the steps. Leave actual costs unknown.
        </p>
        <Link className="btn ink" href={R.ledger + "?tab=add"}>
          Choose a decision
        </Link>
      </Empty>
    );
  const rows = list.records.filter(
    (r) =>
      (!status || r.status === status) &&
      [r.reference, r.supplier_group, r.site, r.process, r.kind]
        .join(" ")
        .toLowerCase()
        .includes(term.trim().toLowerCase()),
  );
  return (
    <section className="desk-panel desk-stack">
      <div className="desk-spread">
        <h2>Source lines</h2>
        <small>
          {rows.length} of {list.records.length} in your scope
        </small>
      </div>
      <div className="desk-grid">
        <Field label="Find a source, site or supplier">
          <input type="search" value={term} dir="auto" onChange={(e) => search(e.target.value)} />
        </Field>
        <Field label="Review status">
          <select value={status} onChange={(e) => filter(e.target.value)}>
            <option value="">All states</option>
            {Object.entries(list.counts).map(([k, n]) => (
              <option value={k} key={k}>
                {titleCase(k)} ({n})
              </option>
            ))}
          </select>
        </Field>
      </div>
      {!rows.length && <p>No matches. Check the search and status filter.</p>}
      <ul className="desk-list">
        {rows.slice(0, limit).map((r) => (
          <li key={r.id}>
            <div className="desk-spread">
              <div>
                <Link dir="auto" href={receiptUrl(r.id)}>
                  <b>{r.reference}</b>
                </Link>
                <p dir="auto">
                  {titleCase(r.kind)} · {r.supplier_group} · {r.site} · Rev {r.revision}
                </p>
              </div>
              <div>
                <b dir="ltr">
                  {r.currency} {r.amount}
                </b>{" "}
                · {r.unit === "each" ? "per piece" : "per 100"}
                <p>
                  {r.process} · Lot {r.quantity}
                </p>
              </div>
              <Badge status={r.status} />
            </div>
            <small>
              {r.eligible
                ? "Eligible only for " + r.purposes.join(", ")
                : "Excluded · " + r.exclusions.map(titleCase).join(", ")}{" "}
              · Through {r.valid_until}
            </small>
          </li>
        ))}
      </ul>
      {limit < rows.length && (
        <button className="btn" type="button" onClick={() => show(limit + 25)}>
          Show more receipts
        </button>
      )}
    </section>
  );
}

export function ReceiptView({ row: r, refresh }: { row: Evidence; refresh: () => void }) {
  const op = useOperation();
  const possible = (r.may_review ? Object.keys(statuses) : r.own_receipt ? ["disputed", "withdrawn"] : []).filter(
    (k) =>
      k !== r.status &&
      (k !== "accepted" ||
        (!["disputed", "accepted"].includes(r.status) && !r.exclusions.some((x) => x !== r.status))),
  );
  const closed = ["withdrawn", "rejected"].includes(r.status);
  function review(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    void op.run(
      () =>
        op.submit(registerPath + "/" + r.id + "/review", {
          decision: textField(form, "decision"),
          reason: textField(form, "reason"),
        }),
      refresh,
    );
  }
  return (
    <div className="desk-stack">
      <section className="desk-panel">
        <div className="desk-spread">
          <h2 dir="auto">{r.reference}</h2>
          <Badge status={r.status} />
        </div>
        <p dir="auto">
          {r.supplier_group} · {r.site} · {r.process} · Revision {r.revision} · {titleCase(r.kind)}
        </p>
        {!r.eligible && <p className="desk-warning">Excluded · {r.exclusions.map(titleCase).join(", ")}</p>}
        <Facts
          values={{
            source_amount: r.currency + " " + r.amount + " " + (r.unit === "each" ? "per piece" : "per 100"),
            lot: r.quantity,
            ...Object.fromEntries(stageFields.filter((name) => r[name] != null).map((name) => [name, r[name]])),
            accepted_quantity: r.quantity_accepted,
            ...(r.fx && {
              usd_per_source_unit: r.fx.usd_rate,
              rate_source: r.fx.source,
              rate_date: r.fx.as_of,
              rate_valid_through: r.fx.valid_through ?? r.fx.as_of,
            }),
            unit_usd: r.price,
            delivered_unit_usd: r.all_in_usd,
            source_date: r.quoted_at,
            valid_through_utc: r.valid_until,
            uses: r.purposes,
            permission: r.permission_ref,
            split: r.split,
            specification: r.spec_revision,
            grade: r.material,
          }}
        />
        {r.weldment && (
          <>
            <h3>Fabrication source per assembly</h3>
            <p>
              Check each amount in {r.currency} against the original record. The approved worksheet is a separate
              buyer declaration.
            </p>
            <Facts
              values={{
                lot: r.weldment.lot,
                shop_process: r.weldment.shop_process,
                inspection: r.weldment.inspection,
                ...Object.fromEntries(components.map((key) => [key, r.weldment?.[key]])),
                assembly_sha256: r.weldment.assembly_sha256,
                approved_worksheet_sha256: r.weldment.breakdown_sha256,
              }}
            />
          </>
        )}
        {r.measurements && (
          <>
            <h3>Job observations</h3>
            <Facts
              values={Object.fromEntries(
                Object.entries(r.measurements)
                  .filter(([, value]) => value != null)
                  .map(([key, value]) => [jobFields[key] ?? key, value]),
              )}
            />
          </>
        )}
        <p>
          <small>
            Receipt <code>{r.id}</code>
          </small>
        </p>
        <p>
          <small>
            Fingerprint <code>{r.fingerprint}</code>
          </small>
        </p>
        <div className="desk-actions">
          <Link className="btn sm" href={R.queue + "?usage=" + r.usage_id}>
            Review decision
          </Link>
          {r.corrects && (
            <Link className="btn sm" href={receiptUrl(r.corrects)}>
              Previous receipt
            </Link>
          )}
          {r.may_write && (closed || ["disputed", "needs_evidence"].includes(r.status)) && (
            <Link className="btn sm" href={entryUrl(r.usage_id) + "&corrects=" + r.id}>
              Add corrected line
            </Link>
          )}
        </div>
        <SourceData label="Original fields, document fingerprints and review trail" value={r} />
      </section>
      <section className="desk-panel desk-stack">
        <h2>Independent review</h2>
        {r.review_history.length ? (
          <ol className="desk-list">
            {r.review_history.map((h, i) => (
              <li key={i}>
                <b>
                  {titleCase(h.decision)} · Member {h.actor}
                </b>
                <p dir="auto">{h.reason}</p>
                <small>{stamp(h.at)}</small>
              </li>
            ))}
          </ol>
        ) : (
          <p>Awaiting a purchasing reviewer for this use.</p>
        )}
        {closed ? (
          <p>This receipt is closed. Use a new reference for a correction.</p>
        ) : (
          <>
            {r.own_receipt && (
              <p className="desk-note">
                You submitted this line. A different person with purchasing authority must review it. You can
                dispute or withdraw permission here.
              </p>
            )}
            {r.kind === "test" && <p>Test data cannot be approved.</p>}
            {!!possible.length && (
              <form onSubmit={review} className="desk-stack">
                <Field label="Review action">
                  <select required name="decision" defaultValue="">
                    <option value="">Choose an action</option>
                    {possible.map((key) => (
                      <option key={key} value={key}>
                        {statuses[key as keyof typeof statuses]}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Reason for decision">
                  <textarea name="reason" required rows={3} maxLength={160} dir="auto" />
                </Field>
                <label className="desk-check">
                  <input type="checkbox" required />I checked the source, scope and permissions. A withdrawal or
                  rejection closes this receipt.
                </label>
                <Problem error={op.error} />
                <div className="desk-actions">
                  <Save busy={op.busy} label="Record decision" />
                </div>
              </form>
            )}
          </>
        )}
      </section>
    </div>
  );
}
