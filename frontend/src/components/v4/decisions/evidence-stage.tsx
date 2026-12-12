"use client";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { R } from "../routes";
import { Badge, DownloadFile, Field, Problem, Save } from "./components";
import { call, submit, useOperation } from "./data";
import { supplier } from "./sourcing-model";
import { Facts } from "./facts";
import { receiptUrl, type Stage } from "./evidence-model";

export function PreviewBatch({ preview, onBack }: { preview: Stage; onBack: () => void }) {
  const op = useOperation();
  const [saved, finish] = useState<Stage | null>(null);
  const report = saved ?? preview;
  const ready = report.counts.ready ?? 0;
  const commit = (e: FormEvent) => {
    e.preventDefault();
    void op.run(() => submit<Stage>(supplier + "/imports/" + preview.id + "/commit", {}), finish);
  };
  return (
    <section className="desk-stack desk-panel">
      <h2
        tabIndex={-1}
        ref={(e) => {
          if (e && document.activeElement === document.body) e.focus();
        }}
      >
        {saved ? "Import receipt" : "Check staged rows"}
      </h2>
      {saved ? (
        <p role="status">
          {report.counts.imported} of {report.submitted} lines imported. Check each result below. New lines still
          require independent review.
        </p>
      ) : (
        <p>
          {ready} of {report.submitted} lines can enter the private register. Duplicates and rejected lines stay out.
        </p>
      )}
      <Facts values={report.counts} />
      <ol className="desk-list">
        {report.rows.map((row) => (
          <li key={row.line}>
            <div className="desk-spread">
              <b dir="auto">
                Line {row.line} · {row.reference ?? "Check the source fields"}
              </b>
              <Badge status={row.status} />
            </div>
            {row.errors.map((error, i) => (
              <p dir="auto" key={i}>
                {error}
              </p>
            ))}
            {row.evidence_id && <Link href={receiptUrl(row.evidence_id)}>Open receipt</Link>}
          </li>
        ))}
      </ol>
      <details className="desk-fold">
        <summary>Batch identifiers</summary>
        <Facts
          values={{ batch: report.id, file_sha256: report.file_sha256, mapping_sha256: report.mapping_sha256 }}
        />
      </details>
      {!saved && ready > 0 && (
        <form className="desk-stack" onSubmit={commit}>
          <label className="desk-check">
            <input type="checkbox" required />I checked the counts and want to import only the ready lines.
          </label>
          <Problem error={op.error} />
          <div className="desk-actions">
            <Save busy={op.busy} label="Import ready lines" />
          </div>
        </form>
      )}
      <div className="desk-actions">
        {!saved && (
          <button type="button" className="btn" disabled={op.busy} onClick={onBack}>
            Edit source
          </button>
        )}
        <Link className="btn" href={R.ledger}>
          Return to register
        </Link>
      </div>
    </section>
  );
}

export function BulkReceipts() {
  const op = useOperation();
  const [stage, show] = useState<Stage | null>(null);
  const [error, warn] = useState("");
  function stageFile(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const file = new FormData(e.currentTarget).get("file");
    if (!(file instanceof File) || file.size === 0 || file.size > 2_000_000) {
      warn("Choose a nonempty CSV up to 2 MB.");
      return;
    }
    warn("");
    void op.run(
      () =>
        call<Stage>(supplier + "/imports/csv", {
          method: "POST",
          headers: { "Content-Type": "text/csv" },
          body: file,
        }),
      show,
    );
  }
  return (
    <div className="desk-stack">
      <form className="desk-panel desk-stack" onSubmit={stageFile} hidden={!!stage}>
        <h2>Import supplier receipts</h2>
        <p>
          Use UTF-8 CSV with the template headers, one source document line per row. Each line needs the identifiers
          of a reviewed decision and its source documents. Previewing stores the staged records in this workspace.
        </p>
        <div className="desk-actions">
          <DownloadFile path={supplier + "/imports/template.csv"} label="Download CSV template" />
          <DownloadFile path={supplier + "/schema"} label="Download field definitions" />
        </div>
        <details className="desk-fold">
          <summary>Format and permission rules</summary>
          <p>
            Use YYYY-MM-DD for dates. Keep decimals as plain text, without thousands separators. Use each or per_100
            as the unit. Amounts in other currencies require a dated USD conversion.
          </p>
          <p>
            Separate permitted purposes with |. Use comparison, planning or training only when authorized. Evaluation
            lines can only be compared. Set test rows to kind test.
          </p>
          <p>
            Use JSON objects for charges, fx, measurements and weldment. Empty optional fields mean unknown. Include a
            new reference and the previous receipt ID in corrects when replacing a closed line.
          </p>
        </details>
        <Field label="Receipt file" hint="Up to 250 lines and 2 MB.">
          <input type="file" name="file" accept=".csv,text/csv" required disabled={op.busy} />
        </Field>
        <label className="desk-check">
          <input type="checkbox" required />I have permission to stage these records and have removed unrelated
          personal information.
        </label>
        {error && <p role="alert">{error}</p>}
        <Problem error={op.error} />
        <div className="desk-actions">
          <Save busy={op.busy} label="Preview file" />
        </div>
      </form>
      {stage && <PreviewBatch preview={stage} onBack={() => show(null)} />}
    </div>
  );
}
