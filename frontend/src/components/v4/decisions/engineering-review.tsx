"use client";

import { useState, type FormEvent } from "react";
import { useShell } from "../shell";
import { Field, Problem, Save, Waiting } from "./components";
import { useOperation, useRead } from "./data";
import { stamp, type Usage } from "./domain";
import { Calculation, Caption, type Check, type Inspection } from "./engineering-calculation";

export type { Inspection } from "./engineering-calculation";
type Details = {
  checks: Check[];
  before: number | null;
  reviewers: { grant_id: string; user_id: number; label: string; expires_at: string | null }[];
  alternatives: { id: string; revision: string; iteration: string; version: number }[];
};
type Done = (message: string) => void;

function Compare({ latest, options }: { latest?: Check; options: Details["alternatives"] }) {
  const [target, choose] = useState("");
  const active = options.some((x) => x.id === target);
  const comparison = useRead<Details>(active ? "/engineering/" + target : null);
  const other = comparison.data?.checks[0];
  const first = latest?.snapshot;
  const second = other?.snapshot;
  return (
    <section className="desk-panel">
      <h2>Compare revisions</h2>
      {!options.length ? (
        <p>No other accessible revisions for this part, site and occurrence.</p>
      ) : (
        <Field
          label="Other revision"
          hint="Only revisions you can read for the same part, site, configuration and occurrence appear here."
        >
          <select value={active ? target : ""} onChange={(e) => choose(e.currentTarget.value)}>
            <option value="">Choose a revision</option>
            {options.map((x) => (
              <option key={x.id} value={x.id}>
                Rev {x.revision} · Iteration {x.iteration} · v{x.version} · {x.id.slice(-6)}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Problem error={comparison.error} retry={comparison.retry} />
      {comparison.loading && <Waiting />}
      {comparison.data && !other && <p>No saved dimensional checks on this revision.</p>}
      {other && second && (
        <>
          {first && (
            <dl className="desk-facts">
              {[first, second].map((x) => (
                <div key={x.usage_id}>
                  <dt>
                    Rev {x.design.revision} · {x.rule.axis} axis · {x.rule.limit} {x.rule.unit}
                  </dt>
                  <dd>{x.bodies.map((b) => b.span_mm + " mm").join(" · ") || "No comparable measurements"}</dd>
                </div>
              ))}
            </dl>
          )}
          <p>
            Each revision uses its own declared limit. Body numbers follow position in that file. Check the
            geometry before matching bodies.
          </p>
          <Calculation check={other} />
        </>
      )}
    </section>
  );
}

function History({ base, details }: { base: string; details: Details }) {
  const [before, select] = useState<number | null>(null);
  const earlier = useRead<Details>(before ? base + "?before=" + before : null);
  const entries = before ? earlier.data?.checks : details.checks;
  const next = before ? earlier.data?.before : details.before;
  return (
    <section className="desk-panel">
      <h2>Measurement history</h2>
      <Problem error={earlier.error} retry={earlier.retry} />
      {earlier.loading && <Waiting />}
      {entries?.map((check) => (
        <details key={check.id} className="desk-fold">
          <summary>
            <Caption check={check} /> · {stamp(check.created_at)}
          </summary>
          <Calculation check={check} />
        </details>
      ))}
      <div className="desk-actions">
        {before && (
          <button className="btn sm" onClick={() => select(null)}>
            Latest checks
          </button>
        )}
        {next && (
          <button className="btn sm" onClick={() => select(next)}>
            Earlier checks
          </button>
        )}
      </div>
    </section>
  );
}

function Inputs({ row, base, details, done }: { row: Usage; base: string; details: Details; done: Done }) {
  const { busy, error, send } = useOperation();
  const head = details.checks[0];
  const rule = head?.snapshot.rule;
  const environment = row.requirements.service_environment ?? {};
  const medium = typeof environment.medium === "string" ? environment.medium : "";
  function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    void send(
      base + "/checks",
      { expected_version: row.version, expected_latest: head?.id ?? null, rule: values },
      () => done("Dimensional check saved. Review the findings and limitations."),
    );
  }
  function change(event: FormEvent<HTMLFormElement>, assign: boolean) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const body = { expected_version: row.version };
    if (assign)
      void send(base + "/assign", { ...body, grant_id: data.get("seat") }, () =>
        done("Reviewer assigned. Recheck this use."),
      );
    else
      void send(
        "/usages/" + row.id,
        {
          ...body,
          requirements: { service_environment: { ...environment, medium: String(data.get("medium")).trim() } },
        },
        () => done("Duty conditions changed. Recheck this use."),
        "PATCH",
      );
  }
  return (
    <section className="desk-panel">
      <h2>{rule ? "Recheck the limit" : "Check a dimension"}</h2>
      <p>
        Compare each body in its original orientation with one drawing limit. Use the same unit for the limit and
        absolute uncertainty. Keep unknown values blank.
      </p>
      <form className="desk-form" onSubmit={check}>
        <div className="desk-grid">
          <Field label="Drawing axis">
            <select name="axis" defaultValue={rule?.axis}>
              {["X", "Y", "Z"].map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
          </Field>
          <Field label="Rule unit">
            <select name="unit" defaultValue={rule?.unit ?? row.design.units}>
              <option value="mm">mm</option>
              <option value="inch">inch</option>
            </select>
          </Field>
          <Field label="Maximum span">
            <input
              name="limit"
              type="number"
              inputMode="decimal"
              required
              min="0.000001"
              step="0.000001"
              max="9999999"
              defaultValue={rule?.limit}
            />
          </Field>
          <Field label="Absolute uncertainty">
            <input
              name="uncertainty"
              type="number"
              inputMode="decimal"
              required
              min="0.000001"
              step="0.000001"
              max="9999999"
              defaultValue={rule?.uncertainty}
            />
          </Field>
          <Field label="Limit and uncertainty source" wide>
            <input name="reference" required maxLength={180} defaultValue={rule?.reference} />
          </Field>
        </div>
        <div>
          <Save label={rule ? "Recheck dimensions" : "Check dimensions"} busy={busy} />
        </div>
      </form>
      <details className="desk-fold">
        <summary>Reviewer and duty conditions</summary>
        <p>
          Assigned to {row.assignee_label ?? "member " + row.assignee}. Either change creates a new requirements
          version. Previous checks and approvals no longer apply.
        </p>
        {row.permissions.includes("admin") &&
          (details.reviewers.length ? (
            <form className="desk-form" onSubmit={(e) => change(e, true)}>
              <Field label="Independent engineering reviewer">
                <select name="seat" required defaultValue="">
                  <option value="">Choose a reviewer</option>
                  {details.reviewers.map((r) => (
                    <option key={r.grant_id} value={r.grant_id} disabled={row.assignee === r.user_id}>
                      {r.label} · {r.user_id}
                      {r.expires_at && " · Expires " + stamp(r.expires_at)}
                    </option>
                  ))}
                </select>
              </Field>
              <div>
                <Save label="Assign reviewer" busy={busy} />
              </div>
            </form>
          ) : (
            <p>Grant independent read and engineering access before assigning a reviewer.</p>
          ))}
        <form className="desk-form" onSubmit={(e) => change(e, false)}>
          <Field label="Service medium" hint="A change affects this use only.">
            <input name="medium" defaultValue={medium} maxLength={120} required pattern=".*\S.*" />
          </Field>
          <div>
            <Save label="Update duty conditions" busy={busy} />
          </div>
        </form>
      </details>
      <Problem error={error} />
    </section>
  );
}

export function EngineeringReview({
  row,
  done,
  inspect,
}: {
  row: Usage;
  done: Done;
  inspect: (value: Inspection) => void;
}) {
  const { uploadAccess } = useShell();
  const base = "/engineering/" + row.id;
  const query = useRead<Details>(base);
  const details = query.data;
  if (!details) return query.loading ? <Waiting /> : <Problem error={query.error} retry={query.retry} />;
  const latest = details.checks[0];
  return (
    <>
      <section className="desk-panel">
        <h2>Dimensional exceptions</h2>
        {!latest && <p>No checks saved. A measurement needs a drawing limit and a stated uncertainty.</p>}
        {latest &&
          (!latest.current || latest.snapshot.version !== row.version ? (
            <p className="desk-warning">
              No current measurement. Recheck the new requirements. Earlier results remain in measurement history.
            </p>
          ) : (
            <Calculation check={latest} inspect={inspect} />
          ))}
      </section>
      {uploadAccess === "controlled" ? (
        <p>This workspace only shows saved measurements.</p>
      ) : row.active && row.permissions.includes("write") ? (
        <Inputs row={row} base={base} details={details} done={done} />
      ) : (
        <p>Read only. Contact {row.owner_label} to request a check or change of reviewer.</p>
      )}
      <Compare latest={latest} options={details.alternatives} />
      {latest && <History base={base} details={details} />}
    </>
  );
}
