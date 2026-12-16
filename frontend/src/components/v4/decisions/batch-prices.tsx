"use client";

import Link from "next/link";
import { unitDollars } from "../measurements";
import { useState, type FormEvent } from "react";
import { R } from "../routes";
import { Back, Badge, Problem, Save, ScreenTitle, Waiting } from "./components";
import { RequestProblem, useOperation, useRead } from "./data";
import { useUsageRefresh } from "./use-usage-refresh";
import { activeDecision, batchLine, batchMatches, currentSelection, type BatchResult } from "./batch";
import { requiredInputs, stamp, type Queue, type Usage } from "./domain";

function unavailable(row: Usage) {
  if (!row.active) return "Outside effective dates";
  if (!row.permissions.includes("write")) return "Read only";
  const missing = requiredInputs(row.requirements);
  return missing.length ? "Add " + missing.join(", ") : null;
}

function Identify({ row }: { row: Usage }) {
  return (
    <span>
      <b dir="auto">
        {row.design.part_number} · Rev {row.design.revision} · v{row.version}
      </b>
      <span className="desk-sub" dir="auto">
        {row.program} · {row.site}
      </span>
      <small>
        <bdi>{row.duty}</bdi> · <bdi>{row.occurrence}</bdi> · <bdi>{row.variant}</bdi>
      </small>
    </span>
  );
}

function Receipt({ rows, result, back }: { rows: Usage[]; result: BatchResult; back: string }) {
  // A successful run can remove every selected row from the originating filter.
  // Recheck the actual uses, independently of that page and any later reorder.
  const latest = useRead<Queue>("/usages?selection=" + rows.map((row) => row.id).join(","));
  useUsageRefresh(latest.data?.items ?? null, latest.revalidate);
  if (!latest.data)
    return (
      <>
        <Back href={back} />
        <p>Calculations saved. Checking the current records.</p>
        {latest.loading && <Waiting />}
        <Problem error={latest.error} retry={latest.retry} />
      </>
    );
  const visible = new Map(latest.data.items.map((row) => [row.id, row]));
  return (
    <>
      <Back href={back} />
      <ScreenTitle
        title="Calculation history"
        subtitle={
          rows.length +
          (rows.length === 1 ? " calculation across " : " calculations across ") +
          result.files +
          (result.files === 1 ? " file" : " files") +
          ". Each use has a separate review."
        }
      />
      <div className="desk-panel desk-table" role="list" aria-label="Recorded calculations">
        {result.decisions.map((decision, i) => {
          const row = rows[i];
          const live = visible.get(row.id);
          if (!live)
            return (
              <p role="listitem" key={decision.id}>
                This use is no longer available.
              </p>
            );
          const current =
            live.active &&
            live.version === row.version &&
            live.decision?.id === decision.id &&
            live.decision.snapshot_hash === decision.snapshot_hash &&
            live.status !== "superseded" &&
            live.status !== "expired";
          return (
            <div key={decision.id} className="desk-row" role="listitem">
              <Identify row={row} />
              <span>
                {current ? <Badge status={live.status} /> : <b>Historical result</b>}
                <small className="desk-sub">
                  {!current
                    ? "Open the use to see the latest decision."
                    : live.decision?.release_ready
                      ? "Review complete"
                      : (live.blockers[0] ?? "Requires review")}
                </small>
              </span>
              <span className="desk-amount">
                <b>
                  {current && live.estimate ? unitDollars(live.estimate.unit_cost_usd) : "No current price"}
                </b>
                <small>
                  {current && live.estimate ? "USD each · " : ""}
                  {row.requirements.quantity?.toLocaleString("en-US")} per order
                </small>
                <small>
                  Model {decision.snapshot.engine_version} · {stamp(decision.created_at)}
                </small>
              </span>
              <span>
                <small>Snapshot</small>
                <code className="desk-sub">{decision.snapshot_hash.slice(0, 16)}</code>
              </span>
              <Link href={R.uses(row.mesh_hash) + "&usage=" + row.id}>
                Open <bdi>{row.site}</bdi> use
              </Link>
            </div>
          );
        })}
      </div>
    </>
  );
}

export function BatchPrices({ items, back, revalidate }: { items: Usage[]; back: string; revalidate: () => void }) {
  const [selection, set] = useState<Usage[]>([]);
  const [result, report] = useState<BatchResult | null>(null);
  const { send, busy, error } = useOperation();
  const waiting = error !== null && (error.status === 0 || error.status >= 500);
  const pinned = busy || waiting || !!result;
  useUsageRefresh(items, revalidate, pinned);
  const chosen = pinned ? selection : currentSelection(selection, items);
  const needsReview = selection.length !== chosen.length;
  const replaced = chosen.filter(activeDecision);
  const files = new Set(chosen.map((row) => row.mesh_hash)).size;
  function calculate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (needsReview || !chosen.length || chosen.length > 20) return;
    void send<BatchResult>("/usages/decision-batch", { lines: chosen.map(batchLine) }, (response) => {
      if (!batchMatches(chosen, response))
        throw new RequestProblem(
          502,
          "The reply did not match your selection. Check the record history before starting another batch.",
        );
      report(response);
      window.scrollTo(0, 0);
    });
  }
  if (result) return <Receipt rows={chosen} result={result} back={back} />;
  return (
    <>
      <Back href={back} />
      <ScreenTitle
        title="Calculate selected uses"
        subtitle="Select up to 20 uses from this queue page. Each calculation uses its own quantity, material and requirements."
      />
      <form className="desk-stack" onSubmit={calculate}>
        <fieldset disabled={busy || waiting} className="desk-panel desk-table">
          <legend>Uses on this page</legend>
          {items.map((row) => {
            const reason = unavailable(row);
            const selected = chosen.some((selected) => selected.id === row.id);
            return (
              <label key={row.id} className="desk-row">
                <span className="desk-check">
                  <input
                    type="checkbox"
                    checked={selected}
                    disabled={!!reason || (!selected && chosen.length >= 20)}
                    onChange={() => set(selected ? chosen.filter((other) => other !== row) : [...chosen, row])}
                  />
                  <Identify row={row} />
                </span>
                <span>
                  <Badge status={row.status} />
                  <small className="desk-sub">
                    File <code>{row.mesh_hash.slice(0, 12)}</code>
                  </small>
                </span>
                <span>
                  {row.requirements.process?.replaceAll("_", " ")}
                  <small className="desk-sub">
                    {row.requirements.material} {row.requirements.grade}
                  </small>
                </span>
                <span>
                  {row.requirements.quantity?.toLocaleString("en-US") ?? "Unknown"} per order
                  <small className="desk-sub">{row.requirements.tolerance_class}</small>
                </span>
                <span>{reason ?? (activeDecision(row) ? "Replaces prior calculation" : "New calculation")}</span>
              </label>
            );
          })}
        </fieldset>
        <div className="desk-panel desk-stack">
          <h2 aria-live="polite">
            {chosen.length} selected · {files} {files === 1 ? "file" : "files"}
          </h2>
          {!!replaced.length && (
            <div className="desk-warning">
              <p>
                Replaces {replaced.length === 1 ? "the calculation" : "calculations"} for{" "}
                {replaced.map((row) => row.design.part_number + " · " + row.site + " · " + row.occurrence).join(", ")}
                .
              </p>
              <label className="desk-check" key={chosen.map((row) => row.id).join("-")}>
                <input type="checkbox" required disabled={busy || waiting} />I understand this supersedes the listed
                calculations and their signatures.
              </label>
            </div>
          )}
          {needsReview && (
            <div className="desk-warning">
              <p role="alert">
                Some selected uses changed or are no longer editable. Review the remaining selection.
              </p>
              <button className="btn sm" type="button" onClick={() => set(chosen)}>
                Keep remaining selection
              </button>
            </div>
          )}
          <Problem error={error} />
          {waiting && <p>The selection is locked. Retry to retrieve the result of this same request.</p>}
          <div className="desk-actions">
            <Save
              label={waiting ? "Retry same batch" : "Calculate batch"}
              busy={busy}
              disabled={needsReview || chosen.length === 0 || error?.status === 409}
            />
            <Link className="btn" href={back}>
              Return to queue
            </Link>
          </div>
        </div>
      </form>
    </>
  );
}
