"use client";

import Link from "next/link";
import { useState } from "react";
import { Badge, Problem, Save } from "./components";
import { useOperation } from "./data";
import { stamp, titleCase } from "./domain";
import { Facts, SourceData } from "./facts";
import { charges, readRequest, rights, type Offer, type Preview, type Comparison } from "./sourcing-model";

export function ConfirmRevoke({ path, kind, done }: { path: string; kind: "request" | "contact"; done: () => void }) {
  const [ask, setAsk] = useState(false);
  const op = useOperation();
  if (!ask)
    return (
      <button className="btn sm" type="button" onClick={() => setAsk(true)}>
        Revoke {kind}
      </button>
    );
  return (
    <form
      className="desk-warning"
      onSubmit={(e) => {
        e.preventDefault();
        void op.run(() => op.call(path, { method: "DELETE" }), done);
      }}
    >
      <b>
        {kind === "contact"
          ? "Revoke every request tied to this facility contact?"
          : "Revoke this request and close replies?"}
      </b>
      <p>
        This blocks future access. Downloaded copies stay with the recipient. Linked prices will lose eligibility.
      </p>
      <div className="desk-actions">
        <button
          disabled={op.busy}
          type="button"
          className="btn"
          onClick={() => {
            setAsk(false);
            op.clear();
          }}
        >
          Cancel
        </button>
        <Save label={"Confirm " + kind + " revocation"} busy={op.busy} />
      </div>
      <Problem error={op.error} />
    </form>
  );
}

export function Package({ invitation: item, parts }: Pick<Preview, "invitation" | "parts">) {
  const line = parts[0];
  return (
    <section className="desk-panel">
      <div className="desk-spread">
        <h2 dir="auto">{item.title}</h2>
        <span className="desk-label">One line · Expires {stamp(item.expires_at)}</span>
      </div>
      <p dir="auto">{item.watermark}</p>
      <Facts
        values={{
          quantity: line.quantity,
          process: line.process,
          material: line.material,
          source_units: line.units,
          tolerance: line.tolerance_class,
          finish: line.specs?.finishes,
          inspection: line.specs?.inspection,
        }}
      />
      {line.fabrication && (
        <>
          <h3>Assembly scope</h3>
          <Facts values={line.fabrication} />
          {!line.fabrication.grade && (
            <p className="desk-warning">
              This earlier request omits the grade. The buyer must issue a replacement before the supplier can
              quote the assembly. Older bids remain in the history and cannot enter comparisons or evidence.
            </p>
          )}
        </>
      )}
      {line.estimate && (
        <div className="desk-warning">
          Internal estimate shared · USD {line.estimate.unit_cost_usd} each at {line.estimate.quantity} pieces.
        </div>
      )}
      <h3>Recipient permissions</h3>
      <ul className="desk-list">
        {item.permissions.map((r) => (
          <li key={r}>{rights[r]}</li>
        ))}
      </ul>
      <p>
        {!line.cad && "CAD withheld. "}
        {!line.estimate && "Internal estimate withheld. "}
        {!item.permissions.includes("redistribute") && "Do not redistribute."}
      </p>
      {(line.cad || item.permissions.includes("zip")) && (
        <p className="desk-warning">
          Once someone downloads a file, revoking access cannot recall it.
          {line.cad && item.permissions.includes("zip") && " The archive includes the original CAD."}
        </p>
      )}
      <SourceData label="Exact shared line" value={line} />
    </section>
  );
}
export function Price({ offer }: { offer: Offer }) {
  const scope = offer.scope;
  return (
    <>
      <div className="desk-spread">
        <strong dir="ltr">
          {offer.currency} {offer.amount} per {scope?.fabrication ? "assembly" : "piece"}
        </strong>
        <small>
          Bid {offer.version} · {stamp(offer.submitted_at)}
        </small>
      </div>
      <Facts
        values={{
          terms: offer.terms,
          lead_days: offer.lead_days,
          day_basis: offer.lead_basis,
          valid_through_utc: scope?.valid_until,
          route: scope?.process,
          lot: scope?.quantity,
          revision: scope?.revision,
        }}
      />
      {scope?.fabrication && (
        <>
          <b>Supplier costs per assembly · {offer.currency}</b>
          <Facts values={scope.fabrication.breakdown} />
        </>
      )}
      {scope?.charges ? (
        <>
          <b>Extra charges for this lot · {offer.currency}</b>
          <Facts
            values={Object.fromEntries(
              Object.entries(charges).map(([k, label]) => [label, scope.charges?.[k as keyof typeof charges]]),
            )}
          />
        </>
      ) : (
        <p className="desk-note">Additional charges unconfirmed. No lot total available.</p>
      )}
    </>
  );
}

export function ComparisonView({ value }: { value: Comparison }) {
  return (
    <section className="desk-panel">
      <div className="desk-spread">
        <h2>Bid comparison</h2>
        <small>As of {stamp(value.as_of)}</small>
      </div>
      <p>
        Lowest lot total first within the same revision, currency, terms and lead basis. Each total adds one set of
        charges to the unit price times quantity. A bid still needs independent review.
      </p>
      {!value.groups.length && <p className="desk-note">No complete, comparable bids yet.</p>}
      {value.groups.map((group) => (
        <section key={JSON.stringify([group.decision_id, group.currency, group.terms, group.lead_basis])}>
          <h3 dir="auto">
            {group.currency} · {group.terms} · {group.lead_basis}
          </h3>
          <div className="desk-grid">
            {group.bids.map((b) => (
              <article className="desk-event" key={b.invitation.id}>
                <Link href={readRequest(b.invitation.id, true)} dir="auto">
                  {b.invitation.watermark}
                </Link>
                <div className="desk-cost">
                  <strong dir="ltr">
                    {group.currency} {b.total}
                  </strong>
                  <span>per lot</span>
                </div>
                <Price offer={b.offer} />
              </article>
            ))}
          </div>
        </section>
      ))}
      {value.excluded.length > 0 && (
        <>
          <h3>Outside the comparison · {value.excluded.length}</h3>
          <ul className="desk-list">
            {value.excluded.map((b) => (
              <li key={b.invitation.id}>
                <div className="desk-spread">
                  <Link dir="auto" href={readRequest(b.invitation.id, true)}>
                    {b.invitation.watermark}
                  </Link>
                  <Badge status={b.invitation.status} />
                </div>
                <p>{b.reasons.map(titleCase).join(" · ")}</p>
                {b.offer && (
                  <details className="desk-fold">
                    <summary>View excluded bid</summary>
                    <Price offer={b.offer} />
                  </details>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
