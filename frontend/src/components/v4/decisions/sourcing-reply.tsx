"use client";

import { useState, type FormEvent } from "react";
import { Field, Problem, Save } from "./components";
import { useOperation } from "./data";
import {
  charges,
  fields,
  inboxPath,
  sentPath,
  textField,
  type Line,
  type Offer,
  type Invitation,
} from "./sourcing-model";
import { titleCase } from "./domain";

function Amount({
  name,
  label,
  value,
  required,
}: {
  name: string;
  label: string;
  value?: string;
  required: boolean;
}) {
  return (
    <Field label={label}>
      <input
        name={name}
        dir="ltr"
        inputMode="decimal"
        required={required}
        pattern="[0-9]{1,10}(\.[0-9]{1,6})?"
        title="Use a positive number or zero, up to six decimal places."
        defaultValue={value}
      />
    </Field>
  );
}
type Done = (message: string, closed?: boolean) => void;
export function BidForm({
  request,
  line,
  last,
  done,
}: {
  request: Invitation;
  line: Line;
  last?: Offer;
  done: Done;
}) {
  const op = useOperation();
  const [complete, change] = useState(false);
  const [basis] = useState(last?.id);
  const [warning, warn] = useState("");
  const scope = last?.scope;
  function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const amount = textField(data, "amount");
    if (!(Number(amount) > 0)) {
      warn("Enter a unit price above zero.");
      return;
    }
    const currency = textField(data, "currency").toUpperCase();
    if (!Intl.supportedValuesOf("currency").includes(currency)) {
      warn("Use a supported three-letter currency code.");
      return;
    }
    warn("");
    const body = {
      line: line.line,
      amount,
      currency,
      lead_days: Number(data.get("lead_days")),
      ...fields(data, ["terms", "lead_basis"]),
      previous_id: last?.id,
      scope: {
        ...fields(data, ["revision", "process", "valid_until"]),
        quantity: Number(data.get("quantity")),
        charges: complete ? fields(data, Object.keys(charges)) : null,
      },
    };
    void op.send<Offer>(
      inboxPath + "/" + request.id + "/offers",
      body,
      (r) => done("Bid " + r.version + " recorded."),
      "POST",
      "idempotency_key",
    );
  }
  return (
    <form onSubmit={send} className="desk-stack" autoComplete="off">
      <p>
        Quote per good piece. Check the route, revision and quantity. Changes to these fields keep the bid outside the
        buyer’s price ranking.
      </p>
      <fieldset disabled={op.busy} className="desk-grid">
        <Amount name="amount" label="Price per piece" value={last?.amount} required />
        <Field label="Currency">
          <input
            dir="ltr"
            name="currency"
            required
            minLength={3}
            maxLength={3}
            pattern="[A-Za-z]{3}"
            placeholder="ISO code"
            defaultValue={last?.currency}
          />
        </Field>
        <Field label="Lot quantity">
          <input
            type="number"
            name="quantity"
            min={1}
            step={1}
            max={2147483647}
            required
            defaultValue={scope?.quantity ?? line.quantity}
          />
        </Field>
        <Field label="Process">
          <input dir="auto" name="process" maxLength={160} required defaultValue={scope?.process ?? line.process} />
        </Field>
        <Field label="Drawing revision">
          <input
            dir="auto"
            name="revision"
            maxLength={160}
            required
            defaultValue={scope?.revision ?? request.revision}
          />
        </Field>
        <Field label="Terms">
          <input name="terms" maxLength={160} required defaultValue={last?.terms ?? ""} dir="auto" />
        </Field>
        <Field label="Lead days">
          <input type="number" name="lead_days" min={0} max={3650} step={1} required defaultValue={last?.lead_days} />
        </Field>
        <Field label="Lead basis">
          <input
            name="lead_basis"
            maxLength={160}
            required
            placeholder="Days measured from…"
            defaultValue={last?.lead_basis ?? ""}
            dir="auto"
          />
        </Field>
        <Field label="Bid valid through (UTC)">
          <input
            name="valid_until"
            type="date"
            required
            min={new Date().toISOString().slice(0, 10)}
            defaultValue={scope?.valid_until}
          />
        </Field>
      </fieldset>
      <fieldset className="desk-options" disabled={op.busy}>
        <legend>Extra charges for the whole lot</legend>
        <label className="desk-check">
          <input type="checkbox" checked={complete} onChange={(e) => change(e.target.checked)} />I can confirm every
          additional charge.
        </label>
        {complete ? (
          <p>Use the bid currency. Enter zero only when included in the unit price or confirmed free.</p>
        ) : (
          <p className="desk-note">
            Charges will be marked unknown. The buyer can read this bid, but cannot rank its total.
          </p>
        )}
        <div className="desk-grid" hidden={!complete}>
          {Object.entries(charges).map(([name, label]) => (
            <Amount
              key={name}
              required={complete}
              name={name}
              label={label}
              value={scope?.charges?.[name as keyof typeof charges]}
            />
          ))}
        </div>
      </fieldset>
      <label className="desk-check">
        <input required type="checkbox" />I confirm this price and scope. The buyer will retain{" "}
        {last ? "both this version and the earlier bid" : "this response"}.
      </label>
      {warning && <p role="alert">{warning}</p>}
      <Problem error={op.error} />
      {basis !== last?.id && (
        <p role="alert">
          Another bid arrived while you were editing. Keep a copy of your draft, then refresh to check the latest
          price.
        </p>
      )}
      <div className="desk-actions">
        <Save busy={op.busy} disabled={basis !== last?.id} label={last ? "Submit correction" : "Submit bid"} />
      </div>
    </form>
  );
}

export function Message({
  request,
  buyer,
  quoted,
  done,
}: {
  request: Invitation;
  buyer: boolean;
  quoted: boolean;
  done: Done;
}) {
  const [action, choose] = useState("question");
  const op = useOperation();
  const options = buyer
    ? quoted
      ? ["question", "answer", "dispute"]
      : ["question", "answer"]
    : ["question", quoted ? "withdraw" : "decline"];
  const close = action === "withdraw" || action === "decline";
  function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const message = textField(new FormData(e.currentTarget), "message");
    const path = (buyer ? sentPath : inboxPath) + "/" + request.id + "/actions";
    void op.send(
      path,
      { action, message },
      () => done(close ? "Request closed." : titleCase(action) + " recorded.", close),
      "POST",
      "idempotency_key",
    );
  }
  return (
    <form className="desk-stack" onSubmit={send}>
      <fieldset className="desk-grid" disabled={op.busy}>
        <Field label="Action">
          <select value={action} onChange={(e) => choose(e.target.value)}>
            {options.map((option) => (
              <option key={option} value={option}>
                {titleCase(option)}
              </option>
            ))}
          </select>
        </Field>
        <Field
          wide
          label="Message"
          hint="Visible to this recipient and the authorized buyers. Keep other suppliers’ prices and private data out of this thread."
        >
          <textarea name="message" required rows={3} maxLength={1000} dir="auto" />
        </Field>
      </fieldset>
      {close && (
        <label className="desk-check">
          <input type="checkbox" required />I understand this closes the request and removes it from my inbox.
        </label>
      )}
      {action === "dispute" && (
        <p className="desk-warning">
          This will exclude the current bid from comparisons until the supplier submits a correction.
        </p>
      )}
      <Problem error={op.error} />
      <div className="desk-actions">
        <Save busy={op.busy} label={close ? "Confirm " + action : "Send " + action} />
      </div>
    </form>
  );
}
