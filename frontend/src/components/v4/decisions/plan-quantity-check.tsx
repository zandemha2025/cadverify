"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Field, Problem, Save } from "./components";
import { useOperation } from "./data";
import type { Usage } from "./domain";
import {
  quantityFields,
  quantityLabels,
  quantityRequest,
  quantitySummary,
  type Calculation,
  type Draft,
  type Issue,
  type QuantityResult,
} from "./plan-quantities";

export function QuantityCheck({ usage, refresh }: { usage: Usage | null; refresh: () => void }) {
  const [kind, setKind] = useState<Calculation>("stock");
  const [draft, setDraft] = useState<Draft>({});
  const [issue, setIssue] = useState<Issue | null>(null);
  const [result, setResult] = useState<QuantityResult | null>(null);
  const [version, setVersion] = useState(usage?.version);
  const inactive = usage?.active === false;
  const changed = version !== usage?.version && Object.keys(draft).length > 0;
  const op = useOperation();

  useEffect(() => {
    if (usage?.id && op.error && [403, 404, 409].includes(op.error.status)) refresh();
  }, [usage?.id, op.error, refresh]);

  function resetResult() {
    op.clear();
    setIssue(null);
    setResult(null);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inactive || op.busy) return;
    resetResult();
    const entry = quantityRequest(kind, draft, usage);
    if (entry.issue) {
      setIssue(entry.issue);
      event.currentTarget.querySelector<HTMLInputElement>("[name=" + entry.issue.field + "]")?.focus();
      return;
    }
    setVersion(usage?.version);
    void op.run(() => op.submit<QuantityResult>("/planning/quantity-check", entry.request), setResult);
  }

  return (
    <section id="quantity-check" className="desk-panel ph-no-capture" aria-labelledby="quantity-title">
      <h2 id="quantity-title">Check quantities</h2>
      <p>
        {kind === "stock"
          ? "Enter pieces for one item at one site. Include reserved pieces in stock on hand. Count only new demand."
          : "Check one size at a time. Divide usable pairs by expected yield and round up to whole starts."}{" "}
        Enter 0 only for a known zero.
      </p>
      <form className="desk-form" method="post" autoComplete="off" onSubmit={submit} noValidate>
        <div className="desk-grid">
          <Field label="Calculation">
            <select
              value={kind}
              disabled={op.busy}
              onChange={(e) => {
                resetResult();
                setKind(e.target.value === "pairs" ? "pairs" : "stock");
              }}
            >
              <option value="stock">Stock shortage</option>
              <option value="pairs">Starts for usable pairs</option>
            </select>
          </Field>
          {quantityFields[kind].map((field) => (
            <Field label={quantityLabels[field]} key={field}>
              <input
                name={field}
                inputMode="numeric"
                required={field !== "capacity"}
                disabled={op.busy}
                value={draft[field] ?? ""}
                aria-invalid={issue?.field === field}
                aria-describedby={issue?.field === field ? "quantity-error" : undefined}
                onChange={(e) => {
                  resetResult();
                  setDraft({ ...draft, [field]: e.target.value });
                }}
              />
            </Field>
          ))}
        </div>
        {issue && (
          <p role="alert" className="desk-problem" id="quantity-error">
            {issue.message}
          </p>
        )}
        {inactive ? (
          <p className="desk-warning">Choose an active use to check quantities.</p>
        ) : changed ? (
          <p className="desk-warning" role="status">
            The reference changed. Review your entries and check again.
          </p>
        ) : null}
        <div className="desk-actions">
          <Save busy={op.busy} disabled={inactive} label="Check quantities" />
          <button
            className="btn"
            type="button"
            disabled={op.busy}
            onClick={() => {
              resetResult();
              setDraft({});
              setVersion(usage?.version);
            }}
          >
            Clear quantities
          </button>
          <small>This check creates no saved scenario, reservation or approval.</small>
        </div>
        {!(op.error?.status === 409 && (changed || inactive)) && <Problem error={op.error} />}
        {result && !changed && !inactive && (
          <p role="status" className="desk-note">
            <strong>{quantitySummary(result)}</strong>
          </p>
        )}
      </form>
    </section>
  );
}
