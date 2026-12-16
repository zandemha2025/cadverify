"use client";

import { useEffect, useState, type FormEvent } from "react";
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
import { components, titleCase, worksheetTotal, type Worksheet } from "./domain";

function Amount({
  name,
  label,
  value,
  required,
  onChange,
}: {
  name: string;
  label: string;
  value?: string;
  required: boolean;
  onChange?: (value: string) => void;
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
        onChange={onChange && ((e) => onChange(e.target.value))}
      />
    </Field>
  );
}
type Done = (message: string, closed?: boolean) => void;
export const ACCESS_CHANGED = "Access to this request changed. Return to the list for current requests.";
function useReply(done: Done) {
  const op = useOperation();
  const denied = [401, 403, 404].includes(op.error?.status ?? 0);
  useEffect(() => {
    if (denied) done(ACCESS_CHANGED, true);
  }, [denied, done]);
  const [saved, save] = useState<(() => void) | null>(null);
  function submit(send: () => void) {
    save(() => send);
    send();
  }
  const retry = op.error?.status === 0 ? saved : null;
  const problem = retry ? (
    <div role="alert" className="desk-problem">
      <p>{op.error?.message}</p>
      <p>Retry the same submission to check for a receipt. Refreshing the request discards your local draft.</p>
    </div>
  ) : (
    <Problem error={op.error} />
  );
  return { ...op, submitReply: submit, retryReply: retry, locked: op.busy || !!retry, problem };
}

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
  const op = useReply(done);
  const [complete, change] = useState(false);
  const [basis] = useState(last?.id);
  const [warning, warn] = useState("");
  const scope = last?.scope;
  const assembly = line.fabrication;
  const [costs, setCosts] = useState<Worksheet>(scope?.fabrication?.breakdown ?? {});
  const assemblyPrice = assembly && worksheetTotal(costs);
  function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (op.retryReply) return op.retryReply();
    const data = new FormData(e.currentTarget);
    const breakdown = assembly
      ? Object.fromEntries(components.map((key) => [key, textField(data, "assembly_" + key)]))
      : null;
    const amount = breakdown ? worksheetTotal(breakdown) : textField(data, "amount");
    if (breakdown && (!amount || amount !== assemblyPrice)) {
      warn("Check the eight assembly costs. Only finishing and overhead may be zero.");
      return;
    }
    if (breakdown && amount && !/^[0-9]{1,10}\.[0-9]{6}$/.test(amount)) {
      warn("The price per assembly must be below 10 billion. Check the currency and costs.");
      return;
    }
    if (!amount || !(Number(amount) > 0)) {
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
        ...(breakdown ? { fabrication: { manifest_sha256: request.manifest_sha256, breakdown } } : {}),
      },
    };
    op.submitReply(
      () =>
        void op.send<Offer>(
          inboxPath + "/" + request.id + "/offers",
          body,
          (r) => done("Bid " + r.version + " recorded."),
          "POST",
          "idempotency_key",
        ),
    );
  }
  return (
    <form onSubmit={send} onInput={() => warn("")} className="desk-stack" autoComplete="off">
      {assembly ? (
        <p dir="auto">
          Quote {line.quantity} completed assemblies in {assembly.grade} · {assembly.shop_process} ·{" "}
          {assembly.inspection}. Ask the buyer for a replacement request if the scope differs.
        </p>
      ) : (
        <p>
          Quote per good piece. Check the route, revision and quantity. Changes to these fields keep the bid outside
          the buyer’s price ranking.
        </p>
      )}
      <fieldset disabled={op.locked} className="desk-grid">
        {!assembly && <Amount name="amount" label="Price per piece" value={last?.amount} required />}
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
            readOnly={!!assembly}
          />
        </Field>
        <Field label="Process">
          <input
            dir="auto"
            name="process"
            maxLength={160}
            required
            defaultValue={scope?.process ?? line.process}
            readOnly={!!assembly}
          />
        </Field>
        <Field label="Drawing revision">
          <input
            dir="auto"
            name="revision"
            maxLength={160}
            required
            defaultValue={scope?.revision ?? request.revision}
            readOnly={!!assembly}
          />
        </Field>
        <Field label="Terms">
          <input name="terms" maxLength={160} required defaultValue={last?.terms ?? ""} dir="auto" />
        </Field>
        <Field label="Lead days">
          <input
            type="number"
            name="lead_days"
            min={0}
            max={3650}
            step={1}
            required
            defaultValue={last?.lead_days}
          />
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
      {assembly && (
        <fieldset className="desk-options" disabled={op.locked}>
          <legend>Costs for one completed assembly</legend>
          <p>Enter the eight amounts in the bid currency. Only finishing and overhead may be zero.</p>
          <div className="desk-grid">
            {components.map((key) => (
              <Amount
                key={key}
                name={"assembly_" + key}
                label={titleCase(key)}
                value={scope?.fabrication?.breakdown[key]}
                required
                onChange={(value) => setCosts((current) => ({ ...current, [key]: value }))}
              />
            ))}
          </div>
          <output className="desk-cost" aria-live="polite">
            Price per assembly <strong dir="ltr">{assemblyPrice ?? "Check the costs"}</strong>
          </output>
          <p>Include routine inspection here. Add only separate lot charges below.</p>
        </fieldset>
      )}
      <fieldset className="desk-options" disabled={op.locked}>
        <legend>Extra charges for the whole lot</legend>
        <label className="desk-check">
          <input type="checkbox" checked={complete} onChange={(e) => change(e.target.checked)} />I can confirm
          every additional charge.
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
        <input required disabled={op.locked} type="checkbox" />I confirm this price and scope. The buyer will
        retain {last ? "both this version and the earlier bid" : "this response"}.
      </label>
      {warning && <p role="alert">{warning}</p>}
      {op.problem}
      {basis !== last?.id && (
        <p role="alert">
          Another bid arrived while you were editing. Keep a copy of your draft, then refresh to check the latest
          price.
        </p>
      )}
      <div className="desk-actions">
        <Save
          busy={op.busy}
          disabled={basis !== last?.id}
          label={op.retryReply ? "Retry same bid" : last ? "Submit correction" : "Submit bid"}
        />
      </div>
    </form>
  );
}

export function Message({
  request,
  buyer,
  last,
  done,
}: {
  request: Invitation;
  buyer: boolean;
  last?: Offer;
  done: Done;
}) {
  const [action, choose] = useState("question");
  const [selected, select] = useState<Offer>();
  const quoted = !!last;
  const targetsBid = action === "dispute" || action === "withdraw";
  const stale = targetsBid && (!selected || selected.id !== last?.id);
  const op = useReply(done);
  const options = buyer
    ? quoted
      ? ["question", "answer", "dispute"]
      : ["question", "answer"]
    : ["question", quoted ? "withdraw" : "decline"];
  const close = action === "withdraw" || action === "decline";
  function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (op.retryReply) return op.retryReply();
    if (stale) return;
    const message = textField(new FormData(e.currentTarget), "message");
    const path = (buyer ? sentPath : inboxPath) + "/" + request.id + "/actions";
    op.submitReply(
      () =>
        void op.send(
          path,
          { action, message, expected_offer_id: targetsBid ? selected?.id : undefined },
          () => done(close ? "Request closed." : titleCase(action) + " recorded.", close),
          "POST",
          "idempotency_key",
        ),
    );
  }
  return (
    <form className="desk-stack" onSubmit={send}>
      <fieldset className="desk-grid" disabled={op.locked}>
        <Field label="Action">
          <select
            value={action}
            onChange={(e) => {
              choose(e.target.value);
              select(last);
            }}
          >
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
      {targetsBid && selected && (
        <p className="desk-note">
          Bid {selected.version} · {selected.currency} {selected.amount}
        </p>
      )}
      {stale && <p role="alert">A newer bid arrived. Read its terms and choose the action again.</p>}
      {close && (
        <label className="desk-check">
          <input type="checkbox" disabled={op.locked} required />I understand this closes the request and removes
          it from my inbox.
        </label>
      )}
      {action === "dispute" && (
        <p className="desk-warning">
          This will exclude the current bid from comparisons until the supplier submits a correction.
        </p>
      )}
      {op.problem}
      <div className="desk-actions">
        <Save
          busy={op.busy}
          disabled={stale}
          label={op.retryReply ? "Retry same message" : close ? "Confirm " + action : "Send " + action}
        />
      </div>
    </form>
  );
}
