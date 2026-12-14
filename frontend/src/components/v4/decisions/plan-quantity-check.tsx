"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Field, Problem, Save } from "./components";
import { RequestProblem, useOperation } from "./data";
import type { Usage } from "./domain";
import { savedPath, scenarioEndpoint } from "./simulation";
import { QuantityOptionsEditor, QuantityProjection } from "./plan-quantity-options";
import {
  canSaveQuantity,
  draftFromQuantity,
  matchesPreview,
  optionsFromQuantity,
  quantityScenario,
  saveQuantity,
  validScenarioName,
  type QuantityPreview,
  type SavedQuantity,
} from "./plan-quantity-scenario";
import {
  activeShift,
  quantityFields,
  quantityLabels,
  quantityRequest,
  quantitySummary,
  type Calculation,
  type Draft,
  type Issue,
  type QuantityResult,
} from "./plan-quantities";

type Checked = { answer: QuantityResult; preview?: QuantityPreview };

export function QuantityCheck({
  usage, refresh, writable, saved,
}: {
  usage: Usage | null;
  refresh: () => void;
  writable: boolean;
  saved?: SavedQuantity;
}) {
  const router = useRouter();
  const [kind, setKind] = useState<Calculation>(saved?.quantity_kind ?? "stock");
  const [draft, setDraft] = useState<Draft>(() => saved ? draftFromQuantity(saved.inputs.quantity) : {});
  const [options, setOptions] = useState(() => optionsFromQuantity(saved?.inputs.quantity));
  const [names, setNames] = useState<Partial<Record<Calculation, string>>>(
    saved ? { [saved.quantity_kind]: saved.title } : {},
  );
  const [issue, setIssue] = useState<Issue | null>(null);
  const [result, setResult] = useState<Checked | null>(
    saved && !saved.stale ? { answer: saved.report.sector, preview: saved } : null,
  );
  const [version, setVersion] = useState(saved?.usage_version ?? usage?.version);
  const [opening, setOpening] = useState(false);
  const title = names[kind] ?? "";
  const inactive = usage?.active === false;
  const entered = Object.keys(draft).length > 0 || !!options.schedule?.length || !!options.shift;
  const changed = version !== usage?.version && entered;
  const current = !changed && !inactive ? result : null;
  const writableHere = canSaveQuantity(writable, usage, !!saved && saved.version !== saved.latest_version);
  const unchanged = saved && title.trim() === saved.title && current?.preview?.input_sha256 === saved.input_sha256;
  const op = useOperation();
  const write = useOperation();
  const busy = op.busy || write.busy || opening;
  const error = op.error ?? write.error;

  useEffect(() => {
    if (error && (error.status === 403 || error.status === 404 || (usage?.id && error.status === 409))) refresh();
  }, [usage?.id, error, refresh]);

  function resetResult() {
    op.clear();
    write.clear();
    setIssue(null);
    setResult(null);
  }

  async function preview(input: ReturnType<typeof quantityScenario>, previous?: QuantityResult) {
    const receipt = await op.submit<QuantityPreview>("/planning/preview", input);
    if (!matchesPreview(receipt, input, previous))
      throw new RequestProblem(409, "The checked quantities changed. Check them again before saving.");
    return receipt;
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inactive || busy) return;
    resetResult();
    const entry = quantityRequest(kind, draft, usage, options);
    if (entry.issue) {
      setIssue(entry.issue);
      event.currentTarget.querySelector<HTMLInputElement>("[name=" + entry.issue.field + "]")?.focus();
      return;
    }
    setVersion(usage?.version);
    const projected = entry.request.kind === "stock" ? entry.request.schedule : entry.request.shift;
    if (saved || projected) {
      void op.run(
        () => preview(quantityScenario(entry.request)),
        (receipt) => setResult({ answer: receipt.report.sector, preview: receipt }),
      );
    } else {
      void op.run(
        () => op.submit<QuantityResult>("/planning/quantity-check", entry.request),
        (answer) => setResult({ answer }),
      );
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !writableHere || !current || unchanged || error?.status === 409 || !validScenarioName(title)) return;
    const entry = quantityRequest(kind, draft, usage, options);
    if (entry.issue) return;
    const complete = (item: SavedQuantity) => {
      setOpening(true);
      router.replace(savedPath(item.id, item.version));
    };
    const commit = (receipt: QuantityPreview) => {
      const body = saveQuantity(receipt, title, saved?.version);
      if (saved) {
        void write.run(
          () => write.submit<SavedQuantity>(scenarioEndpoint(saved.id) + "/revisions", body),
          complete,
        );
      } else void write.send<SavedQuantity>("/planning/scenarios", body, complete);
    };
    if (current.preview) commit(current.preview);
    else void op.run(() => preview(quantityScenario(entry.request), current.answer), commit);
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
              disabled={busy || !!saved}
              onChange={(e) => {
                resetResult();
                setKind(e.target.value === "pairs" ? "pairs" : "stock");
              }}
            >
              <option value="stock">Stock shortage</option>
              <option value="pairs">Starts for usable pairs</option>
            </select>
          </Field>
          {quantityFields[kind].map((field) => field === "capacity" && activeShift(options) ? null : (
            <Field label={quantityLabels[field]} key={field}>
              <input
                name={field}
                inputMode="numeric"
                required={field !== "capacity"}
                disabled={busy}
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
        <QuantityOptionsEditor
          kind={kind}
          options={options}
          change={(next) => {
            resetResult();
            setOptions(next);
          }}
          busy={busy}
          issue={issue}
        />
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
          <Save busy={op.busy} disabled={busy || inactive} label="Check quantities" />
          <button
            className="btn"
            type="button"
            disabled={busy}
            onClick={() => {
              resetResult();
              setDraft(saved ? draftFromQuantity(saved.inputs.quantity) : {});
              setOptions(optionsFromQuantity(saved?.inputs.quantity));
              setNames(saved ? { [saved.quantity_kind]: saved.title } : {});
              setVersion(saved?.usage_version ?? usage?.version);
              if (saved && !saved.stale) setResult({ answer: saved.report.sector, preview: saved });
            }}
          >
            {saved ? "Reset to saved version" : "Clear quantities"}
          </button>
          <small>Checking alone saves nothing and reserves no stock or capacity.</small>
        </div>
        {current && (
          <>
            <p role="status" className="desk-note">
              <strong>{quantitySummary(current.answer)}</strong>
            </p>
            <QuantityProjection answer={current.answer} />
          </>
        )}
      </form>
      {!(error?.status === 409 && (changed || inactive)) && <Problem error={error} />}
      {error?.status === 409 && saved && (
        <p><a href={savedPath(saved.id)} target="_blank" rel="noopener noreferrer">Open latest version in a new tab</a></p>
      )}
      {writableHere && (saved || current) && (
        <form className="desk-form" method="post" autoComplete="off" onSubmit={save}>
          <div className="desk-grid">
            <Field label="Scenario name">
              <input
                value={title}
                dir="auto"
                required
                disabled={busy}
                aria-invalid={!!title && !validScenarioName(title)}
                onChange={(event) => setNames({ ...names, [kind]: event.target.value })}
              />
            </Field>
            <div>
              <p>{usage ? "People with access to this use can read the saved simulation." : "Saved simulations without a reference are private to you."}</p>
              {!saved && <p>Cost unknown. No prices entered.</p>}
            </div>
          </div>
          {title && !validScenarioName(title) && <p role="alert">Enter a name of up to 160 characters.</p>}
          {saved && !current && <p>Check the edited quantities before saving.</p>}
          <div className="desk-actions">
            <Save
              busy={write.busy || opening}
              label={saved ? "Save new version" : "Save scenario"}
              disabled={busy || !current || !validScenarioName(title) || !!unchanged || error?.status === 409}
            />
          </div>
        </form>
      )}
      {!writableHere && current && <p>Read-only access. You can check quantities here without saving them.</p>}
    </section>
  );
}
