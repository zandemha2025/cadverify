"use client";

import { useRef, useState } from "react";
import { Field, Problem, Save } from "./components";
import { useOperation } from "./data";
import {
  blank,
  labels,
  practice,
  practiceContent,
  preview,
  readContents,
  type Batch,
  type Draft,
  type Sample,
  type Source,
} from "./import-model";

const hints = {
  sap: "Materials, inventory, order lines, receipts and reversals",
  windchill: "Revisions, part usage, alternatives and effectivity",
  teamcenter: "Item revisions, structure and drawing datasets",
  mes: "Operation events, calendars and machine availability",
  sourcing: "Quotes, lot charges, validity dates and exclusions",
  quality: "Inspection reports, lot holds and dispositions",
};

type Props = { draft: Draft; edit: (next: Draft) => void; review: (batch: Batch) => void; cancel: () => void };

export function ImportForm({ draft: d, edit, review, cancel }: Props) {
  const op = useOperation();
  const picker = useRef<HTMLInputElement>(null);
  const [issue, warn] = useState("");
  const [reading, setReading] = useState(false);
  const [confirm, request] = useState<"example" | "clear" | null>(null);
  function update(patch: Partial<Draft>) {
    warn("");
    request(null);
    op.clear();
    edit({ ...d, ...patch });
  }
  async function load(file: File) {
    setReading(true);
    try {
      const content = await readContents(file);
      update({
        content,
        fileName: file.name,
        format: /\.json$/i.test(file.name) ? "json" : /\.csv$/i.test(file.name) ? "csv" : d.format,
        training: d.training || practiceContent(content),
      });
    } catch (error) {
      // Never submit the previously selected file after a failed replacement.
      update({ content: "", fileName: "" });
      warn(error instanceof Error ? error.message : "Unable to read the selected file.");
    } finally {
      if (picker.current) picker.current.value = "";
      setReading(false);
    }
  }
  function replace(action: "example" | "clear") {
    if (
      confirm !== action &&
      (d.content ||
        d.cursor ||
        d.expected_rows ||
        d.sites ||
        d.mapping ||
        d.as_of ||
        d.quantities ||
        d.currencies ||
        d.catalog ||
        d.version !== "v1" ||
        d.freshness !== "168")
    ) {
      request(action);
      return;
    }
    if (action === "clear") update(blank(d.source));
    else
      void op.run(
        () => op.call<Sample>("/imports/samples/" + d.source),
        (sample) => update(practice(sample)),
      );
  }
  const busy = reading || op.busy;
  return (
    <form
      className="desk-panel desk-form"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || confirm) return;
        try {
          const body = preview(d);
          void op.run(() => op.submit<Batch>("/imports/preview", body), review);
        } catch (error) {
          warn(error instanceof Error ? error.message : "Review the export settings.");
        }
      }}
    >
      <fieldset className="desk-form" disabled={busy}>
        <div className="desk-spread">
          <h2>Source file</h2>
          <div className="desk-actions">
            <button type="button" className="btn sm" onClick={() => replace("example")}>
              Load example
            </button>
            <button type="button" className="btn sm" onClick={() => replace("clear")}>
              Clear fields
            </button>
          </div>
        </div>
        {confirm && (
          <div className="desk-warning desk-stack" role="alert">
            <p>This replaces the entire draft, including its file.</p>
            <div className="desk-actions">
              <button type="button" className="btn sm" onClick={() => request(null)}>
                Keep draft
              </button>
              <button type="button" className="btn sm" onClick={() => replace(confirm)}>
                {confirm === "example" ? "Replace with example" : "Clear draft"}
              </button>
            </div>
          </div>
        )}
        <div className="desk-grid">
          <Field label="Source">
            <select value={d.source} onChange={(e) => update({ source: e.target.value as Source })}>
              {Object.entries(labels).map(([key, name]) => (
                <option value={key} key={key}>
                  {name}
                </option>
              ))}
            </select>
            <small>{hints[d.source]}</small>
          </Field>
          <Field label="Format">
            <select value={d.format} onChange={(e) => update({ format: e.target.value as Draft["format"] })}>
              <option value="csv">CSV with header row</option>
              <option value="json">JSON array of records</option>
            </select>
          </Field>
        </div>
        {d.training && (
          <p className="desk-warning">
            This example uses fictional records. Edits and replacement files stay fictional. Select Clear fields
            before starting with your own records.
          </p>
        )}
        <Field label="Choose file" hint="One UTF-8 file up to 8 MB. You can also paste its contents below.">
          <input
            type="file"
            ref={picker}
            accept=".csv,.json,text/csv,application/json"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              if (file) void load(file);
            }}
          />
        </Field>
        {d.fileName && (
          <p role="status">
            Selected <bdi>{d.fileName}</bdi>. Editing the contents will replace the original bytes.
          </p>
        )}
        {d.content.length > 120000 ? (
          <details className="desk-fold">
            <summary>Preview the first 4,000 characters</summary>
            <pre dir="ltr">{d.content.slice(0, 4000)}</pre>
            <p>For large files, make corrections in the source and choose the file again.</p>
          </details>
        ) : (
          <Field label="File contents">
            <textarea
              rows={6}
              required
              spellCheck={false}
              dir="ltr"
              value={d.content}
              onChange={(e) =>
                update({
                  content: e.target.value,
                  fileName: "",
                  training: d.training || practiceContent(e.target.value),
                })
              }
            />
          </Field>
        )}
        {reading && <p role="status">Reading the selected file…</p>}
        <h2>Export controls</h2>
        <p>
          Enter the counts and timestamp from the export report. A partial file can be checked. Only a complete
          snapshot can replace the current one.
        </p>
        <div className="desk-grid">
          <Field label="Exported at" hint="Use the timestamp with its time zone.">
            <input
              value={d.as_of}
              required
              maxLength={160}
              dir="ltr"
              placeholder="2026-01-12T09:30:00+03:00"
              onChange={(e) => update({ as_of: e.target.value })}
            />
          </Field>
          <Field label="Cursor" hint="The export identifier or page token.">
            <input
              value={d.cursor}
              required
              maxLength={160}
              dir="auto"
              onChange={(e) => update({ cursor: e.target.value })}
            />
          </Field>
          <Field label="Expected rows" hint="Exclude the header and exact duplicates.">
            <input
              required
              type="number"
              min={1}
              max={10000}
              value={d.expected_rows}
              onChange={(e) => update({ expected_rows: e.target.value })}
            />
          </Field>
          <Field label="Maximum age in hours">
            <input
              required
              type="number"
              min={1}
              max={8760}
              value={d.freshness}
              onChange={(e) => update({ freshness: e.target.value })}
            />
          </Field>
          <Field label="Allowed facilities" hint="One facility ID per line.">
            <textarea rows={2} value={d.sites} onChange={(e) => update({ sites: e.target.value })} />
          </Field>
          {d.source === "sap" && (
            <Field label="Catalog revision" hint="Optional. Use the revision from the compatibility report.">
              <input maxLength={160} value={d.catalog} onChange={(e) => update({ catalog: e.target.value })} />
            </Field>
          )}
        </div>
        <details className="desk-fold">
          <summary>Column mapping and control totals</summary>
          <p>
            For custom column names, map every header. Each line pairs the source header with its destination field.
            Advance the version whenever the mapping changes.
          </p>
          <div className="desk-grid">
            <Field label="Mapping version">
              <input
                required
                maxLength={160}
                value={d.version}
                onChange={(e) => update({ version: e.target.value })}
              />
            </Field>
            <Field label="Column mapping">
              <textarea
                rows={3}
                dir="ltr"
                placeholder={"Item=source_key\nRevision=revision"}
                value={d.mapping}
                onChange={(e) => update({ mapping: e.target.value })}
              />
            </Field>
            <Field label="Quantity totals" hint="Group by record type and original unit.">
              <textarea
                dir="ltr"
                rows={3}
                placeholder={"order/EA=10\nreceipt/EA=6"}
                value={d.quantities}
                onChange={(e) => update({ quantities: e.target.value })}
              />
            </Field>
            <Field label="Currency totals" hint="One exact decimal per currency.">
              <textarea
                dir="ltr"
                rows={3}
                placeholder="USD=92.50"
                value={d.currencies}
                onChange={(e) => update({ currencies: e.target.value })}
              />
            </Field>
          </div>
        </details>
        <label className="desk-check">
          <input type="checkbox" checked={d.complete} onChange={(e) => update({ complete: e.target.checked })} />
          This export includes every page and every required record.
        </label>
      </fieldset>
      <p className="desk-note">
        {d.training
          ? "Preview saves a practice record. Only a local training sandbox can publish fictional sources."
          : "Preview saves the rows for review in this organization. Publication is a separate step."}{" "}
        No change goes to the source system.
      </p>
      {issue && (
        <p className="desk-warning" role="alert">
          {issue}
        </p>
      )}
      <Problem error={op.error} />
      <div className="desk-actions">
        <Save busy={busy} disabled={!!confirm} label="Preview import" />
        <button className="btn" type="button" disabled={busy} onClick={cancel}>
          Back to history
        </button>
      </div>
    </form>
  );
}
