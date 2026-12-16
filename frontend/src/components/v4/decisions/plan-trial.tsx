"use client";

import { useState } from "react";
import { Field } from "./components";
import { readPath, rowsAt, type Inputs } from "./simulation";

export function Trial({ inputs }: { inputs: Inputs }) {
  const trial = readPath(inputs, ["portfolio", "trial"]) as Inputs | undefined;
  const jobs = rowsAt(inputs, ["portfolio", "jobs"]);
  const resources = Object.keys(readPath(inputs, ["portfolio", "calendars"]) as Inputs);
  const [enabled, enable] = useState(!!trial);
  const [id, choose] = useState(String(trial?.job_id ?? jobs[0]?.id));
  const job = jobs.find((row) => row.id === id);
  const routes = rowsAt(job, ["alternates"]);
  const outage = trial?.outage as Inputs | undefined;
  const [down, select] = useState(String(outage?.resource ?? ""));
  if (!jobs.length) return null;
  return (
    <details className="desk-fold">
      <summary>Move a job or test an outage</summary>
      <p>
        Compare one job with the original schedule. Each run starts with the same existing reservations. A
        shift here never books equipment.
      </p>
      <label className="plan-check">
        <input name="trial" type="checkbox" checked={enabled} onChange={(e) => enable(e.target.checked)} />
        Test a schedule change
      </label>
      {enabled && (
        <>
          <div className="desk-grid">
            <Field label="Job to move">
              <select name="trial_job" value={id} onChange={(e) => choose(e.target.value)}>
                {jobs.map((row, i) => (
                  <option key={i} value={String(row.id)}>
                    {String(row.id)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Proposed start minute" hint={"Original start limit · minute " + String(job?.ready)}>
              <input
                key={id}
                type="number"
                min="0"
                max="100000000"
                name="trial_ready"
                placeholder="Use original limit"
                defaultValue={id === trial?.job_id ? String(trial?.ready ?? "") : ""}
              />
            </Field>
            <Field label="Simulated route" hint="All candidates compete for the same calendars.">
              <select
                key={id}
                name="trial_route"
                defaultValue={id === trial?.job_id ? String(trial?.route ?? "") : ""}
              >
                <option value="">Original resources</option>
                {routes.map((row, i) => (
                  <option key={i} value={String(row.id)}>
                    {String(row.id)} · {String(row.site)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Resource offline" hint="Select a machine, tool or absent person.">
              <select name="trial_out" value={down} onChange={(e) => select(e.target.value)}>
                <option value="">No outage</option>
                {resources.map((key) => (
                  <option key={key}>{key}</option>
                ))}
              </select>
            </Field>
            {down && (
              <>
                <Field label="Outage start minute">
                  <input
                    type="number"
                    min="0"
                    required
                    name="trial_start"
                    defaultValue={String(outage?.start ?? "")}
                  />
                </Field>
                <Field label="Outage end minute">
                  <input
                    type="number"
                    min="1"
                    required
                    name="trial_end"
                    defaultValue={String(outage?.end ?? "")}
                  />
                </Field>
              </>
            )}
          </div>
          <p>Minutes start at zero on day one. Week two starts at minute 10080.</p>
          {routes.map((row) => (
            <small key={String(row.id)}>
              {String(row.id)} · {String(row.original)} → {String(row.replacement)} ·{" "}
              {String(row.qualification ?? "No qualification")} · {String(row.status)} from minute{" "}
              {String(row.valid_from)} to {String(row.valid_until)}
            </small>
          ))}
        </>
      )}
    </details>
  );
}

export function applyTrial(draft: Inputs, fields: FormData) {
  const portfolio = draft.portfolio as Inputs;
  if (!fields.has("trial")) {
    delete portfolio.trial;
    return;
  }
  const job = String(fields.get("trial_job"));
  const trial: Inputs = { job_id: job };
  const start = fields.get("trial_ready");
  if (start) trial.ready = Number(start);
  const route = fields.get("trial_route");
  if (route) trial.route = route;
  const resource = fields.get("trial_out");
  if (resource) {
    const a = Number(fields.get("trial_start")),
      b = Number(fields.get("trial_end"));
    if (b <= a) throw new Error("The outage must end after it starts.");
    trial.outage = { resource, start: a, end: b };
  }
  portfolio.trial = trial;
}
