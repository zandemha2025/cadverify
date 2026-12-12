"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { R } from "../routes";
import { Back, Badge, Problem, Save, ScreenTitle } from "./components";
import { RequestProblem, useOperation } from "./data";
import { activeDecision, batchLine, batchMatches, type BatchResult } from "./batch";
import { exactMoney, requiredInputs, stamp, type Usage } from "./domain";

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
          const current = decision.status !== "superseded" && decision.status !== "expired";
          return (
            <div key={decision.id} className="desk-row" role="listitem">
              <Identify row={row} />
              <span>
                <Badge status={decision.status} />
                <small className="desk-sub">
                  {decision.release_ready ? "Review complete" : (decision.blockers[0] ?? "Requires review")}
                </small>
              </span>
              <span className="desk-amount">
                <b>
                  {current && decision.estimate
                    ? exactMoney(decision.estimate.unit_cost_usd, "USD")
                    : "No current price"}
                </b>
                <small>
                  {current && decision.estimate ? "USD each · " : ""}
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

export function BatchPrices({ items, back, changed }: { items: Usage[]; back: string; changed: () => void }) {
  const [rows] = useState(items);
  const [chosen, set] = useState<Usage[]>([]);
  const [result, report] = useState<BatchResult | null>(null);
  const { send, busy, error } = useOperation();
  const waiting = error !== null && (error.status === 0 || error.status >= 500);
  const replaced = chosen.filter(activeDecision);
  const files = new Set(chosen.map((row) => row.mesh_hash)).size;
  function calculate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!chosen.length || chosen.length > 20) return;
    void send<BatchResult>("/usages/decision-batch", { lines: chosen.map(batchLine) }, (response) => {
      if (!batchMatches(chosen, response))
        throw new RequestProblem(
          502,
          "The reply did not match your selection. Check the record history before starting another batch.",
        );
      report(response);
      changed();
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
          {rows.map((row) => {
            const reason = unavailable(row);
            const selected = chosen.includes(row);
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
          <Problem error={error} />
          {waiting && <p>The selection is locked. Retry to retrieve the result of this same request.</p>}
          <div className="desk-actions">
            <Save
              label={waiting ? "Retry same batch" : "Calculate batch"}
              busy={busy}
              disabled={chosen.length === 0 || error?.status === 409}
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
