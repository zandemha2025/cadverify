"use client";

import { useState } from "react";
import Link from "next/link";
import { R } from "../routes";
import { stamp, titleCase } from "./domain";
import { Field, Problem, Save, Waiting } from "./components";
import { useOperation, useRead } from "./data";
import { Pager } from "./control-files";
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
export { Audit } from "./control-audit";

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
