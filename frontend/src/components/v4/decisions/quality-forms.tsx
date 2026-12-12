"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { R } from "../routes";
import { Empty, Field, Problem, Save, Waiting } from "./components";
import { useOperation, useRead } from "./data";
import type { Queue, Usage } from "./domain";
import { endpoint, type CaseDetail, type Scope } from "./quality-model";

function Reason() {
  return (
    <Field label="Reason">
      <input required name="reason" maxLength={1000} pattern=".*\S.*" autoComplete="off" />
    </Field>
  );
}

function Quantity({ maximum }: { maximum: number }) {
  return (
    <Field label="Quantity">
      <input required name="quantity" type="number" min={1} max={maximum} step={1} defaultValue={maximum} />
    </Field>
  );
}

export function NewCase({ usage }: { usage: string | null }) {
  const [offset, setOffset] = useState(0);
  const [id, setId] = useState(usage ?? "");
  const bound = useRead<Usage>(usage ? "/usages/" + usage : null);
  const queue = useRead<Queue>(usage ? null : "/usages?limit=50&offset=" + offset);
  const records = usage ? bound : queue;
  const rows = bound.data ? [bound.data] : queue.data?.items;
  const choices = rows?.filter((x) => x.active && x.permissions.includes("write") && x.requirements.quantity);
  const selected = choices?.find((x) => x.id === id);
  const op = useOperation();
  const router = useRouter();
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selected) return;
    const fields = new FormData(e.currentTarget);
    void op.send<CaseDetail>(
      endpoint,
      {
        usage_id: selected.id,
        usage_version: selected.version,
        lot: fields.get("lot"),
        specification: fields.get("specification"),
        quantity: Number(fields.get("quantity")),
        reason: fields.get("reason"),
      },
      (item) => router.push(R.quality + "?case=" + item.id),
    );
  }
  return (
    <section className="desk-panel">
      <h2>Request a certificate</h2>
      <p>The request stays in your workspace. No message goes to a supplier.</p>
      {records.loading && <Waiting />}
      <Problem error={records.error} retry={records.retry} />
      {records.data && (
        <>
          {choices?.length ? (
            <form className="desk-form" onSubmit={save}>
              <Field label="Part and facility">
                <select
                  name="usage"
                  value={id}
                  disabled={!!usage}
                  onChange={(e) => setId(e.target.value)}
                  required
                >
                  <option value="">Choose an editable use</option>
                  {choices.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.design.part_number} · Rev {x.design.revision} · {x.site} · {x.occurrence} ·{" "}
                      {x.id.slice(-6)}
                    </option>
                  ))}
                </select>
              </Field>
              {selected && (
                <div className="desk-grid" key={selected.id + ":" + selected.version}>
                  <Field label="Lot">
                    <input
                      name="lot"
                      required
                      maxLength={180}
                      defaultValue={selected.requirements.quality?.lot}
                    />
                  </Field>
                  <Field label="Specification and edition">
                    <input
                      name="specification"
                      required
                      maxLength={180}
                      defaultValue={selected.requirements.quality?.specification}
                    />
                  </Field>
                  <Quantity maximum={selected.requirements.quantity!} />
                  <Reason />
                </div>
              )}
              <Problem error={op.error} />
              <div className="desk-actions">
                <Save busy={op.busy} disabled={!selected} label="Create request" />
              </div>
            </form>
          ) : (
            <Empty title="No editable uses with a quantity">
              <p>Choose a use with an active revision, a specified quantity and editing access.</p>
            </Empty>
          )}
          <div className="desk-actions">
            {offset > 0 && (
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  setOffset(offset - 50);
                  setId("");
                }}
              >
                Previous uses
              </button>
            )}
            {queue.data && queue.data.count > offset + 50 && (
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  setOffset(offset + 50);
                  setId("");
                }}
              >
                Next uses
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function EvidenceFields({ scope }: { scope: Scope }) {
  const [hash, setHash] = useState("");
  const [error, setError] = useState("");
  const generation = useRef(0);
  async function load(file?: File) {
    const token = ++generation.current;
    if (!file) return;
    setHash("");
    setError("");
    if (file.size === 0 || file.size > 8 * 1024 * 1024) {
      setError("Use a nonempty file up to 8 MiB or enter its SHA-256.");
      return;
    }
    try {
      const bytes = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      if (token !== generation.current) return;
      setHash(Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join(""));
    } catch {
      if (token !== generation.current) return;
      setError("Couldn’t read this file. Enter its SHA-256.");
    }
  }
  return (
    <>
      <fieldset>
        <legend>Certificate evidence</legend>
        <p>Check the suggested scope against the document. Store the original in your approved repository.</p>
        <div className="desk-grid">
          <Field label="Certificate reference">
            <input name="reference" required maxLength={180} />
          </Field>
          <Field label="Issuer">
            <input name="issuer" required maxLength={180} />
          </Field>
          <Field label="Certificate lot">
            <input name="lot" required maxLength={180} defaultValue={scope.lot} />
          </Field>
          <Field label="Certificate facility">
            <input name="site" required maxLength={180} defaultValue={scope.site} />
          </Field>
          <Field label="Specification and edition">
            <input name="specification" required maxLength={180} defaultValue={scope.specification} />
          </Field>
          <Quantity maximum={scope.quantity} />
          <Field label="Issue date">
            <input type="date" name="issued" required />
          </Field>
          <Field label="Valid through">
            <input type="date" name="expires" required />
          </Field>
          <Field label="Calculate hash locally" hint="Optional. The file stays on this device.">
            <input type="file" onChange={(e) => void load(e.target.files?.[0])} />
          </Field>
          <Field label="Document SHA-256">
            <input
              name="sha256"
              required
              spellCheck={false}
              value={hash}
              pattern="[a-f0-9]{64}"
              onChange={(e) => {
                generation.current++;
                setHash(e.target.value.trim().toLowerCase());
              }}
            />
          </Field>
          {error && <p role="alert">{error}</p>}
        </div>
      </fieldset>
      <fieldset>
        <legend>Inspection</legend>
        <div className="desk-grid">
          <Field label="Inspection plan">
            <input name="inspection_plan" required maxLength={180} />
          </Field>
          <Field label="Inspection date">
            <input name="inspected" required type="date" />
          </Field>
          <Field label="Characteristic">
            <input name="characteristic" required maxLength={180} />
          </Field>
          <Field label="Samples">
            <input name="samples" required type="number" min={1} max={scope.quantity} />
          </Field>
          <Field label="Unit">
            <input name="unit" required maxLength={180} />
          </Field>
          {(["lower", "measured", "upper"] as const).map((key, i) => (
            <Field key={key} label={["Lower limit", "Measured result", "Upper limit"][i]}>
              <input
                name={key}
                required
                inputMode="decimal"
                maxLength={23}
                pattern="-?[0-9]{1,12}([.][0-9]{1,9})?"
              />
            </Field>
          ))}
          <Field label="First article">
            <select name="first_article" required defaultValue="">
              <option value="">Choose a result</option>
              <option value="pass">Pass</option>
              <option value="fail">Fail</option>
              <option value="missing">Missing</option>
            </select>
          </Field>
        </div>
      </fieldset>
    </>
  );
}

const actions = {
  certificate: "Submit evidence",
  replacement: "Request replacement",
  exception: "Request exception",
  accept: "Accept review",
  reject: "Reject submission",
};

const confirmLabels = {
  certificate: "Send for review",
  replacement: "Confirm replacement request",
  exception: "Submit exception request",
  accept: "Record acceptance",
  reject: "Record rejection",
};

export function QualityActions({ record, onSaved }: { record: CaseDetail; onSaved: () => void }) {
  const choices = (Object.keys(actions) as (keyof typeof actions)[]).filter((key) =>
    key === "accept"
      ? record.can_accept
      : key === "reject"
        ? record.can_review
        : record.can_edit && (key !== "exception" || record.can_request_exception),
  );
  const [action, choose] = useState<keyof typeof actions>();
  const op = useOperation();
  if (!choices.length) return null;
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!action || !choices.includes(action)) return;
    const { reason, ...fields } = Object.fromEntries(new FormData(e.currentTarget));
    const details =
      action === "certificate"
        ? { certificate: { ...fields, quantity: Number(fields.quantity), samples: Number(fields.samples) } }
        : action === "exception"
          ? { quantity: Number(fields.quantity), expires: fields.expires }
          : {};
    void op.send<CaseDetail>(
      endpoint + "/" + record.id + "/events",
      { expected_version: record.version, action, reason, ...details },
      onSaved,
    );
  }
  return (
    <section className="desk-panel">
      <h2>{record.can_review ? "Independent quality review" : "Update this lot"}</h2>
      <div className="desk-actions">
        {choices.map((k) => (
          <button
            key={k}
            className="btn"
            type="button"
            disabled={op.busy}
            aria-pressed={action === k}
            onClick={() => {
              choose(action === k ? undefined : k);
              op.clear();
            }}
          >
            {actions[k]}
          </button>
        ))}
      </div>
      {action && (
        <form key={action} onSubmit={save} className="desk-form">
          {action === "certificate" && <EvidenceFields scope={record.scope} />}
          {action === "replacement" && (
            <p>
              Reopen the request for this lot. The previous record stays in the history. No supplier email is
              sent.
            </p>
          )}
          {action === "exception" && (
            <>
              <p>
                Ask an assigned quality reviewer to consider a missing document for at most 30 days. An
                exception never qualifies a certificate.
              </p>
              <div className="desk-grid">
                <Quantity maximum={record.scope.quantity} />
                <Field label="Exception valid through">
                  <input name="expires" required type="date" />
                </Field>
              </div>
            </>
          )}
          <Reason />
          {(action === "accept" || action === "reject") && (
            <label className="desk-check">
              <input type="checkbox" required />I independently checked the lot, facility, specification,
              inspection and dates.
            </label>
          )}
          <Problem error={op.error} />
          <div className="desk-actions">
            <Save label={confirmLabels[action]} busy={op.busy} />
          </div>
        </form>
      )}
    </section>
  );
}
