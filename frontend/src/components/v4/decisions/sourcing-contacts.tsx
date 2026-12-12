"use client";

import { useState, type FormEvent } from "react";
import { Empty, Field, Problem, Save, Waiting } from "./components";
import { useOperation, useRead, submit } from "./data";
import { stamp, utcInput } from "./domain";
import { ConfirmRevoke } from "./sourcing-parts";
import { supplier, contactsPath, fields, afterDays, type Contact } from "./sourcing-model";

export function AccountProof() {
  const [show, display] = useState(false);
  const query = useRead<{ verified_name: string; proof: string; recipient_id: number }>(
    show ? supplier + "/identity" : null,
  );
  return (
    <section className="desk-panel">
      <div className="desk-spread">
        <h2>Verify my account</h2>
        <button
          type="button"
          className="btn sm"
          aria-expanded={show}
          onClick={() => {
            display(!show);
            if (!show) query.retry();
          }}
        >
          {show ? "Hide proof" : "Show account proof"}
        </button>
      </div>
      <p>
        To receive requests, give the buyer your account email and this code through a trusted channel. The buyer must
        verify your authority at the facility separately.
      </p>
      {query.loading && <Waiting />}
      <Problem error={query.error} retry={query.retry} />
      {query.data && (
        <div className="desk-event">
          <b dir="auto">{query.data.verified_name}</b>
          <p>The code changes at midnight UTC. Share it only with the buyer who needs to confirm your account.</p>
          <Field label="Account proof">
            <textarea
              dir="ltr"
              rows={3}
              readOnly
              autoComplete="off"
              value={query.data.proof}
              onFocus={(e) => e.currentTarget.select()}
            />
          </Field>
        </div>
      )}
    </section>
  );
}

function Approve({ done }: { done: () => void }) {
  const op = useOperation();
  const [problem, warn] = useState("");
  function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget,
      data = new FormData(form);
    const expires_at = utcInput(data.get("expires_at"));
    if (!expires_at) {
      warn("Choose a valid UTC date and time.");
      return;
    }
    warn("");
    const values = fields(data, [
      "email",
      "proof",
      "facility_id",
      "supplier_group",
      "contact_label",
      "verification_ref",
    ]);
    void op.run(
      () => submit<Contact>(contactsPath, { ...values, expires_at }),
      () => {
        form.reset();
        done();
      },
    );
  }
  return (
    <form className="desk-panel desk-stack" autoComplete="off" onSubmit={send}>
      <div>
        <h2>Approve a facility contact</h2>
        <p>
          Match the account proof with an independent record of the person’s authority. This grants no access to
          files.
        </p>
      </div>
      <fieldset className="desk-grid" disabled={op.busy}>
        <Field label="Account email">
          <input type="email" name="email" required maxLength={160} dir="ltr" />
        </Field>
        <Field label="Account proof">
          <input
            type="password"
            dir="ltr"
            name="proof"
            autoComplete="new-password"
            required
            pattern="[0-9a-f]{64}"
            title="Enter the 64 characters shown in the recipient’s inbox."
          />
        </Field>
        <Field label="Supplier group">
          <input name="supplier_group" dir="auto" required maxLength={160} />
        </Field>
        <Field label="Facility ID">
          <input name="facility_id" dir="auto" required maxLength={160} />
        </Field>
        <Field label="Watermark label" hint="Printed on the recipient’s copy, next to the facility and their name.">
          <input name="contact_label" required maxLength={160} dir="auto" />
        </Field>
        <Field label="Approval expires (UTC)" hint="Up to one year from today.">
          <input type="datetime-local" name="expires_at" required min={afterDays(0)} max={afterDays(365)} />
        </Field>
        <Field
          wide
          label="Independent verification reference"
          hint="Reference a current authorization record. Keep personal documents out of this field."
        >
          <input name="verification_ref" required maxLength={160} dir="auto" />
        </Field>
        <label className="desk-full desk-check">
          <input type="checkbox" required />I confirmed this person can respond for this facility.
        </label>
      </fieldset>
      {problem && <p role="alert">{problem}</p>}
      <Problem error={op.error} />
      <div className="desk-actions">
        <Save label="Approve contact" busy={op.busy} />
      </div>
    </form>
  );
}

export function Contacts() {
  const records = useRead<{ contacts: Contact[] }>(contactsPath);
  const [notice, change] = useState("");
  const rows = records.data?.contacts;
  return (
    <div className="desk-stack">
      {notice && (
        <p role="status" className="desk-note">
          {notice}
        </p>
      )}
      <Problem error={records.error} retry={records.retry} />
      {records.loading && <Waiting />}
      {rows &&
        (rows.length ? (
          <section className="desk-panel">
            <h2>Current approvals · {rows.length}</h2>
            <ul className="desk-list">
              {rows.map((c) => (
                <li key={c.id}>
                  <div className="desk-spread">
                    <div>
                      <b dir="auto">
                        {c.verified_name} · {c.facility_id}
                      </b>
                      <p dir="auto">
                        {c.supplier_group} · {c.contact_label}
                      </p>
                      <small>
                        Expires {stamp(c.expires_at)} · Account {c.recipient_id}
                      </small>
                    </div>
                    <ConfirmRevoke
                      path={contactsPath + "/" + c.id}
                      kind="contact"
                      done={() => {
                        change("Facility approval revoked.");
                        records.retry();
                      }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <Empty title="No approved contacts">
            <p>Ask the supplier to open their inbox and choose Show account proof.</p>
          </Empty>
        ))}
      {rows && (
        <Approve
          done={() => {
            change("Contact approved. Choose an approved decision to share a request.");
            records.retry();
          }}
        />
      )}
    </div>
  );
}
