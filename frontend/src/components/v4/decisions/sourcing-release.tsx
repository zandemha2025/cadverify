"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { R } from "../routes";
import { Back, Empty, Field, Problem, Save, ScreenTitle, Waiting } from "./components";
import { useRead, useOperation } from "./data";
import { stamp, utcInput, type Usage } from "./domain";
import { Package, ComparisonView } from "./sourcing-parts";
import {
  supplier,
  sentPath,
  contactsPath,
  contactTab,
  afterDays,
  readRequest,
  rights,
  sameContact,
  textField,
  type Contact,
  type Preview,
  type Invitation,
  type RequestDetail,
  type Permission,
  type Comparison,
} from "./sourcing-model";

type Bound = { copy: Preview; body: object };
const extras = (Object.keys(rights) as Permission[]).filter((r) => r !== "preview");
function Issue({ usage, contacts, previous }: { usage: Usage; contacts: Contact[]; previous?: Invitation }) {
  const router = useRouter();
  const [view, preview] = useState<Bound | null>(null);
  const [selected, select] = useState(previous ? (contacts.find((c) => sameContact(previous, c))?.id ?? "") : "");
  const [warning, warn] = useState("");
  const op = useOperation();
  const contact = contacts.find((c) => c.id === selected);
  const decision = usage.decision;
  if (!decision?.release_ready || !usage.active || !usage.permissions.includes("release"))
    return (
      <p className="desk-warning">
        Access is on hold. Return to the decision to check the current requirements, permissions and signatures.
      </p>
    );
  if (previous?.status === "superseded")
    return (
      <p className="desk-warning">
        This request already has a replacement. Open the current request before reviewing another change.
      </p>
    );
  if (previous && !contact)
    return (
      <p className="desk-warning">
        Renewal needs the same verified recipient, supplier group and facility. Ask a workspace administrator to
        check the contact.
      </p>
    );

  function review(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const expires_at = utcInput(data.get("expires"));
    if (!decision || !contact || !expires_at || textField(data, "contact") !== contact.id) {
      warn("Confirm the recipient and expiry.");
      return;
    }
    const body = {
      usage_id: usage.id,
      usage_version: usage.version,
      decision_id: decision.id,
      snapshot_hash: decision.snapshot_hash,
      recipient_id: contact.recipient_id,
      supplier_group: contact.supplier_group,
      facility_id: contact.facility_id,
      expires_at,
      permissions: ["preview", ...data.getAll("permission")],
      previous_id: previous?.id,
    };
    warn("");
    void op.run(
      () => op.submit<Preview>(sentPath + "/preview", body),
      (copy) => preview({ copy, body }),
    );
  }
  function issue(e: FormEvent) {
    e.preventDefault();
    if (!view) return;
    void op.run(
      () => op.submit<Invitation>(sentPath, { ...view.body, preview_digest: view.copy.manifest_sha256 }),
      (result) => router.replace(readRequest(result.id, true)),
    );
  }
  const uncertain = !!view && op.error?.status === 0;
  const until = contact ? new Date(contact.expires_at).toISOString().slice(0, 16) : null;
  const max = afterDays(90);
  return (
    <div className="desk-stack">
      <form className="desk-panel desk-stack" onSubmit={review} hidden={!!view}>
        <h2>{previous ? "Replace a request" : "Invite a supplier"}</h2>
        <p>One named recipient at one facility. Their inbox will show this quantity. The system sends no email.</p>
        {previous && (
          <p className="desk-warning">
            Replacing {previous.title} will close the original and start a new reply history. Choose the rights
            again.
          </p>
        )}
        <fieldset disabled={op.busy} className="desk-grid">
          <Field label="Facility contact">
            <select name="contact" value={selected} onChange={(e) => select(e.target.value)} required>
              <option value="">Choose a verified contact</option>
              {contacts
                .filter((c) => !previous || sameContact(previous, c))
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.verified_name} · {c.facility_id} · {c.supplier_group} · {c.recipient_id}
                  </option>
                ))}
            </select>
          </Field>
          <Field label="Request expires (UTC)" hint="Within 90 days and before the facility approval ends.">
            <input
              type="datetime-local"
              name="expires"
              required
              min={afterDays(0)}
              max={until && until < max ? until : max}
            />
          </Field>
        </fieldset>
        {contact && (
          <div className="desk-event">
            <b dir="auto">
              {contact.verified_name} · {contact.supplier_group} · {contact.facility_id}
            </b>
            <small>
              Account {contact.recipient_id} · Approval ends {stamp(contact.expires_at)}
            </small>
          </div>
        )}
        <fieldset key={selected} className="desk-options" disabled={op.busy}>
          <legend>Additional rights</legend>
          <p>The recipient can view this line. Select each additional permission explicitly.</p>
          <div className="desk-grid">
            {extras.map((k) => (
              <label key={k} className="desk-check">
                <input type="checkbox" name="permission" value={k} />
                {rights[k]}
              </label>
            ))}
          </div>
        </fieldset>
        {warning && <p role="alert">{warning}</p>}
        <div className="desk-actions">
          <Save busy={op.busy} label="Preview recipient copy" />
        </div>
      </form>
      {view && (
        <form className="desk-stack" onSubmit={issue}>
          <div
            className="desk-note"
            role="status"
            tabIndex={-1}
            ref={(e) => {
              if (e && document.activeElement === document.body) e.focus();
            }}
          >
            {uncertain
              ? "Delivery unconfirmed. Retry this exact request or check Sent requests."
              : "Recipient preview · No access granted yet"}
          </div>
          <Package {...view.copy} />
          <section className="desk-panel desk-stack">
            <small>
              Manifest SHA-256 <code>{view.copy.manifest_sha256}</code>
            </small>
            <label className="desk-check">
              <input type="checkbox" required />I approve this recipient, quantity, expiry and set of permissions
              {previous ? ", replacing the previous request" : ""}.
            </label>
            <div className="desk-actions">
              <button
                className="btn"
                disabled={op.busy || uncertain}
                type="button"
                onClick={() => {
                  preview(null);
                  op.clear();
                }}
              >
                Edit permissions
              </button>
              <Save
                busy={op.busy}
                label={
                  uncertain
                    ? previous
                      ? "Retry same replacement"
                      : "Retry same request"
                    : previous
                      ? "Replace request"
                      : "Issue request"
                }
              />
            </div>
          </section>
        </form>
      )}
      <Problem error={op.error} />
    </div>
  );
}

export function SourcingRelease({ id, renew, admin }: { id: string; renew: string | null; admin: boolean }) {
  const usage = useRead<Usage>("/usages/" + id);
  const row = usage.data;
  const authorized = !!row?.permissions.includes("release");
  const contacts = useRead<{ contacts: Contact[] }>(authorized ? contactsPath : null);
  const previous = useRead<RequestDetail>(authorized && renew ? sentPath + "/" + renew : null);
  const bids = useRead<Comparison>(authorized ? supplier + "/comparison/" + id : null);
  const ready = !!row?.decision?.release_ready;
  return (
    <div className="desk-stack">
      <Back href={R.queue + "?usage=" + id} label="Review decision" />
      <Problem error={usage.error} retry={usage.retry} />
      {usage.loading && <Waiting />}
      {row && (
        <>
          <ScreenTitle
            title={row.design.part_number + " · " + row.design.revision}
            subtitle={row.program + " · " + row.site + " · " + row.variant + " · Requirements v" + row.version}
            actions={
              admin && (
                <Link className="btn" href={contactTab}>
                  Manage contacts
                </Link>
              )
            }
          />
          {!authorized ? (
            <p className="desk-warning">
              You need release permission on this use to invite a supplier or compare bids.
            </p>
          ) : (
            <>
              {bids.loading && <Waiting label="Checking bid eligibility…" />}
              <Problem error={bids.error} retry={bids.retry} />
              {bids.data && bids.data.excluded.length + bids.data.groups.length > 0 && (
                <>
                  <ComparisonView value={bids.data} />
                  <div className="desk-actions">
                    <button type="button" className="btn sm" onClick={bids.retry}>
                      Refresh comparison
                    </button>
                    <Link href={R.ledger} className="btn sm">
                      Review price evidence
                    </Link>
                  </div>
                </>
              )}
              {!ready && <p className="desk-warning">This decision needs new approval before release.</p>}
              <Problem error={contacts.error} retry={contacts.retry} />
              <Problem error={previous.error} retry={previous.retry} />
              {(contacts.loading || previous.loading) && <Waiting />}
              {ready &&
                contacts.data &&
                (!renew || previous.data) &&
                (contacts.data.contacts.length ? (
                  <Issue
                    key={id + ":" + renew}
                    usage={row}
                    contacts={contacts.data.contacts}
                    previous={previous.data?.invitation}
                  />
                ) : (
                  <Empty title="No approved contacts">
                    <p>
                      Ask a workspace administrator to verify a supplier’s account and facility before releasing
                      this decision.
                    </p>
                  </Empty>
                ))}
            </>
          )}
        </>
      )}
    </div>
  );
}
