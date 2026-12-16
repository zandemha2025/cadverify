"use client";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { R } from "../routes";
import { Badge, Empty, Field, Problem, Save, Waiting } from "./components";
import { useOperation, useRead } from "./data";
import { stamp, titleCase } from "./domain";
import {
  fitsPath,
  jobFields,
  receiptUrl,
  trainingCandidate,
  type Evidence,
  type Fit,
  type Impact,
  type Metric,
  type Report,
} from "./evidence-model";
import { Facts, SourceData } from "./facts";
import { supplier, textField } from "./sourcing-model";

const holdReason: Record<string, string> = {
  calculation_changed: "The calculation differs from the saved inputs.",
  author_permission_changed: "The author’s original permission has changed.",
  input_unavailable: "A source is no longer eligible. Check permissions, approvals and the evaluation set.",
  review_authority_changed: "The original reviewer’s purchasing permission has changed.",
  unverified_approval: "The original approval could not be verified.",
};

function measureName(key: string) {
  if (key === "delivered_unit_usd") return "Delivered cost per piece (USD)";
  return jobFields[key] ?? titleCase(key);
}

const pct = (n: number | null) =>
  n == null ? "Unknown" : (n * 100).toLocaleString("en-US", { maximumFractionDigits: 2 }) + "%";
function Statistics({ value }: { value: Metric }) {
  return (
    <Facts
      values={{
        matched: value.count,
        relative_count: value.relative_count,
        median_absolute_error: pct(value.median_absolute),
        p90_absolute_error: pct(value.p90_absolute),
        mean_signed_error: pct(value.signed_bias),
        interval_count: value.interval_count,
        interval_coverage: pct(value.interval_coverage),
      }}
    />
  );
}
export function PrivateReport() {
  const data = useRead<Report>(supplier + "/report");
  const report = data.data;
  if (!report) return data.loading ? <Waiting /> : <Problem error={data.error} retry={data.retry} />;
  return (
    <div className="desk-stack">
      <section className="desk-panel">
        <h2>Private comparisons</h2>
        <p>
          Each comparison needs a matching prediction, source and permission. Relative error uses the observed
          value as the denominator. Quotes, orders and actuals are separate. These observations cannot validate the
          pricing model. A later source date only establishes calendar order. It cannot establish that the price
          was hidden when the prediction was recorded.
        </p>
        {report.lots.some((lot) => lot.basis === "buyer_declared_usd_per_assembly") && (
          <p className="desk-note">
            Fabrication comparisons use buyer-declared worksheets. Inspect the breakdown by basis to separate them
            from engine estimates.
          </p>
        )}
        {Object.entries(report.metrics)
          .filter(([, v]) => v.count > 0)
          .map(([key, value]) => (
            <div key={key} className="desk-event">
              <h3>
                {titleCase(key)} · {value.count} matched
              </h3>
              <Statistics value={value} />
            </div>
          ))}
        {!Object.values(report.metrics).some((v) => v.count) && (
          <p className="desk-note">No comparable observations. Accuracy is unknown.</p>
        )}
        <h3>Excluded records by reason</h3>
        {Object.keys(report.exclusions).length ? (
          <>
            <Facts values={report.exclusions} />
            {!!report.exclusion_rows?.length && (
              <details className="desk-fold">
                <summary>
                  Inspect {report.exclusion_rows.length} excluded {report.exclusion_rows.length === 1 ? "line" : "lines"}
                </summary>
                <p>A single line can have several reasons. Excluded lines contribute no prices.</p>
                <ul className="desk-list">
                  {report.exclusion_rows.map((line) => (
                    <li key={line.id}>
                      <Link href={receiptUrl(line.id)}>{line.id}</Link>
                      <p>{line.reasons.map(titleCase).join(" · ")}</p>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        ) : (
          <p>No exclusions recorded.</p>
        )}
        {report.actual_count != null && report.missing_observations && (
          <>
            <h3>Missing job observations</h3>
            {report.actual_count === 0 ? (
              <p>No eligible actual costs to check.</p>
            ) : Object.keys(report.missing_observations).length ? (
              <>
                <p>Counts cover {report.actual_count} eligible {report.actual_count === 1 ? "actual cost" : "actual costs"}. A measured zero counts as recorded.</p>
                <Facts values={Object.fromEntries(
                  Object.entries(report.missing_observations).map(([key, count]) => [measureName(key), count]),
                )} />
              </>
            ) : (
              <p>Every eligible job has measurements and a delivered cost.</p>
            )}
          </>
        )}
        <h3>Missing predictions</h3>
        {Object.keys(report.missing_predictions).length ? (
          <Facts values={report.missing_predictions} />
        ) : (
          <p>{report.lots.length ? "Every recorded observation has an estimate." : "No eligible observations to check."}</p>
        )}
        {report.breakdown.length > 0 && (
          <details className="desk-fold">
            <summary>Breakdown by process, supplier, period, timing, basis and dataset</summary>
            {report.breakdown.map((r) => (
              <div className="desk-event" key={JSON.stringify([r.group, r.value, r.metric])}>
                <b dir="auto">
                  {titleCase(r.group)} · {r.value} · {titleCase(r.metric)}
                </b>
                <Statistics value={r} />
              </div>
            ))}
          </details>
        )}
      </section>
      <section className="desk-panel">
        <h2>Quantity reconciliation</h2>
        {!report.lots.length && <p>No eligible lot data.</p>}
        <ol className="desk-list">
          {report.lots.map((lot) => (
            <li key={lot.id}>
              <div className="desk-spread">
                <Link href={receiptUrl(lot.id)}>{lot.id}</Link>
                <Badge
                  status={
                    lot.difference ? "quantity_difference" : lot.fully_reconciled ? "reconciled" : "missing_stages"
                  }
                />
              </div>
              <Facts
                values={{
                  ...lot.quantities,
                  currency: lot.currency,
                  tooling_once: lot.tooling_once,
                  day_basis: lot.lead_basis,
                  model: lot.model_version,
                  basis: lot.basis ? titleCase(lot.basis) : "Unknown",
                  estimate_date: lot.snapshot_date,
                  source_date: lot.source_date,
                  timing: lot.timing ? titleCase(lot.timing) : "Unknown",
                }}
              />
              {lot.observations?.length > 0 && (
                <details className="desk-fold">
                  <summary>Inspect matched and missing values</summary>
                  <p>
                    Prices are USD per piece, adjusted for accepted pieces when available. Tooling above is a
                    single charge in the original currency.
                  </p>
                  {!!lot.missing_observations?.length && (
                    <p>Missing from the job record · {lot.missing_observations.map(measureName).join(" · ")}</p>
                  )}
                  {lot.decision_id && (
                    <Facts values={{
                      decision: lot.decision_id,
                      snapshot_SHA256: lot.snapshot_hash,
                      source_document_SHA256: lot.source_doc_sha256,
                    }} />
                  )}
                  {lot.observations.map((row) => (
                    <div className="desk-event" key={row.metric}>
                      <b>{measureName(row.metric)}</b>
                      <Facts values={{ observed: row.observed, estimate: row.estimated ?? "Unavailable" }} />
                    </div>
                  ))}
                </details>
              )}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
function FitRow({ fit, changed }: { fit: Fit; changed: () => void }) {
  const op = useOperation();
  const submitReview = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    void op.run(
      () =>
        op.submit(fitsPath + "/" + fit.id + "/review", {
          decision: textField(form, "action"),
          reason: textField(form, "reason"),
          fingerprint: fit.fingerprint,
        }),
      changed,
    );
  };
  return (
    <article className="desk-panel desk-stack">
      <div className="desk-spread">
        <h3>
          {fit.process} · {fit.model_version}
        </h3>
        <Badge status={fit.status} />
      </div>
      <p dir="auto">{fit.reason}</p>
      <Facts
        values={{
          distinct_designs: fit.independent_cad_count,
          private_factor: fit.factor ?? "Withheld",
          reviewer: fit.reviewed_by,
          reviewed_at: fit.reviewed_at && stamp(fit.reviewed_at),
        }}
      />
      <small>
        Fingerprint <code>{fit.fingerprint}</code>
      </small>
      {fit.inputs.length > 0 && (
        <details className="desk-fold">
          <summary>Recompute from {fit.inputs.length} inputs</summary>
          <p>
            For each CAD file take the median ratio of observed to estimated cost. Then take the median across
            files.
          </p>
          <ul className="desk-list">
            {fit.inputs.map((input) => (
              <li key={input.id}>
                <Link href={receiptUrl(input.id)}>{input.id}</Link>
                <p>
                  Observed USD {input.actual} · Estimated USD {input.baseline}
                </p>
                <small>
                  SHA-256 <code>{input.fingerprint}</code>
                </small>
              </li>
            ))}
          </ul>
        </details>
      )}
      {fit.status === "quarantined" && (
        <p className="desk-warning">
          {holdReason[fit.hold_reason ?? ""] ?? "Check permissions, approvals and the evaluation set."} The factor and input prices are withheld.
        </p>
      )}
      {!!fit.history?.length && (
        <details className="desk-fold">
          <summary>Study review history</summary>
          <ol className="desk-list">
            {fit.history.map((event) => (
              <li key={event.decision + event.at}>
                <b>{event.decision === "approve" ? "Private calculation approved" : "Private calculation rolled back"}</b>
                <p>{stamp(event.at)} · {event.actor == null ? "Former reviewer" : "Reviewer " + event.actor}</p>
              </li>
            ))}
          </ol>
        </details>
      )}
      {fit.may_review && fit.status !== "rolled_back" && (
        <form className="desk-stack" onSubmit={submitReview}>
          <Field label="Study decision">
            <select name="action" required defaultValue="">
              <option value="">Choose a decision</option>
              {fit.status === "pending" && <option value="approve">Approve this private calculation</option>}
              <option value="rollback">Roll back this calculation</option>
            </select>
          </Field>
          <Field label="Study review reason">
            <input name="reason" maxLength={160} required dir="auto" />
          </Field>
          <Problem error={op.error} />
          <div className="desk-actions">
            <Save busy={op.busy} label="Record study review" />
          </div>
        </form>
      )}
    </article>
  );
}
export function Studies({ records }: { records: Evidence[] }) {
  const [revision, refresh] = useState(0);
  const fits = useRead<{ fits: Fit[] }>(fitsPath, revision);
  const op = useOperation();
  const options = records.filter(trainingCandidate);
  const [selected, choose] = useState<string[]>([]);
  const renew = () => refresh((r) => r + 1);
  function calculate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const reason = textField(new FormData(form), "reason");
    void op.run(
      () => op.submit(fitsPath, { evidence_ids: selected, reason }),
      () => {
        choose([]);
        form.reset();
        renew();
      },
    );
  }
  return (
    <div className="desk-stack">
      <p className="desk-note">
        Private calculations only. Neither approval nor rollback changes production prices. Withdrawing a source
        puts its dependent calculations on hold.
      </p>
      {!!options.length ? (
        <form onSubmit={calculate} className="desk-panel desk-stack">
          <h2>Compare a private calibration</h2>
          <p>
            Choose approved actual costs from one site, process, material class and model version. Only working
            records with explicit training rights appear.
          </p>
          {options.map((r) => (
            <label key={r.id} className="desk-check">
              <input
                type="checkbox"
                checked={selected.includes(r.id)}
                onChange={(e) =>
                  choose(e.target.checked ? [...selected, r.id] : selected.filter((id) => id !== r.id))
                }
              />
              <span dir="auto">
                {r.reference} · {r.site} · {r.process} · USD {r.price}
              </span>
            </label>
          ))}
          <Field label="Reason for study">
            <input name="reason" required maxLength={160} dir="auto" />
          </Field>
          <Problem error={op.error} />
          <div className="desk-actions">
            <Save
              busy={op.busy}
              label="Calculate private factor"
              disabled={!selected.length || selected.length > 250}
            />
          </div>
        </form>
      ) : (
        <Empty title="No eligible inputs to fit">
          <p>
            Study inputs require independently accepted actual costs, permission for training and write access.
            Trials and held-out results stay separate.
          </p>
        </Empty>
      )}
      {fits.loading && <Waiting />}
      <Problem error={fits.error} retry={fits.retry} />
      {fits.data?.fits.map((f) => <FitRow key={f.id} fit={f} changed={renew} />)}
    </div>
  );
}

const linkDescription = {
  recorded: "Saved adjustment ID",
  conflict: "Saved details conflict with the adjustment record",
  unresolved: "No matching adjustment in this workspace",
  measured: "Measured range only",
  summary_only: "Adjustment recorded without a route",
};

function AdjustmentLinks({ legacy }: { legacy: Impact["legacy"] }) {
  const [open, show] = useState(false);
  const decisions = legacy.decisions.filter((r) => r.calibrated_routes?.length);
  if (!legacy.shop_adjustments || !decisions.length) return null;
  const byId = new Map(legacy.shop_adjustments.map((a) => [a.id, a]));
  return (
    <details className="desk-fold" onToggle={(e) => show(e.currentTarget.open)}>
      <summary>Inspect adjustment links</summary>
      <p>
        The price impact remains unknown. A saved ID identifies the adjustment. Undo affects future estimates
        and leaves the original decision unchanged.
      </p>
      {open &&
        decisions.map((decision) => (
          <div className="desk-event" key={decision.id}>
            <h3>Decision <bdi>{decision.id}</bdi></h3>
            {decision.calibrated_routes?.map((route, i) => {
              const adjustment = route.adjustment_id && byId.get(route.adjustment_id);
              return (
                <Facts
                  key={i}
                  values={{
                    process: route.process,
                    quantity: route.quantity,
                    reference: linkDescription[route.link],
                    ...(adjustment && {
                      adjustment_id: adjustment.id,
                      status: titleCase(adjustment.status),
                      applied: stamp(adjustment.applied_at),
                      ...(adjustment.undone_at && { undone: stamp(adjustment.undone_at) }),
                      factors:
                        adjustment.sources_current && route.link === "recorded" && route.process
                          ? adjustment.factors[route.process]
                          : "Withheld",
                    }),
                  }}
                />
              );
            })}
          </div>
        ))}
    </details>
  );
}

export function Lineage() {
  const data = useRead<Impact>(supplier + "/impact");
  const op = useOperation();
  const [note, feedback] = useState("");
  const result = data.data;
  if (!result) return data.loading ? <Waiting /> : <Problem error={data.error} retry={data.retry} />;
  const { legacy } = result;
  const unknown = legacy.decisions.filter((r) => r.impact === "unknown" && !r.quarantined);
  function quarantine(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const reason = textField(new FormData(e.currentTarget), "reason");
    void op.run(
      () =>
        op.submit<{ stale: string[] }>(supplier + "/impact/quarantine", {
          fingerprint: legacy.fingerprint,
          reason,
        }),
      (r) => {
        feedback(r.stale.length === 1 ? "1 decision marked stale." : r.stale.length + " decisions marked stale.");
        data.retry();
      },
    );
  }
  return (
    <div className="desk-stack">
      {note && (
        <p className="desk-note" role="status">
          {note}
        </p>
      )}
      <section className="desk-panel">
        <h2>Prior cost decisions</h2>
        <p>
          Scope includes this workspace’s existing decisions and PDFs still in the local cache. Downloaded copies
          cannot be counted or recalled.
        </p>
        <Facts
          values={{
            decisions: legacy.decisions.length,
            unresolved: unknown.length,
            quarantined: legacy.decisions.filter((r) => r.quarantined).length,
            job_cost_study: legacy.bundle.status,
            shop_adjustment: legacy.shop_adjustment?.status ?? "Unknown",
            ...(legacy.bundle.costable_jobs != null && {
              jobs_with_estimates: legacy.bundle.costable_jobs,
              held_out_jobs: legacy.bundle.held_out,
            }),
            blockers: result.promotion_blockers,
          }}
        />
        {legacy.shop_adjustment?.status === "held" && (
          <p className="desk-warning" role="status">
            Shop adjustment on hold. Check the jobs and undo or replace the adjustment in{" "}
            <Link href={R.actuals}>Actual costs</Link>. New estimates exclude it.
          </p>
        )}
        <p className={result.promotion_blockers.includes("unverified_calibration") ? "desk-warning" : "desk-note"}>
          <span>
            {result.promotion_blockers.includes("unverified_calibration") &&
              "The saved job study cannot be verified. New estimates exclude its measured ranges. "}
            To rebuild ranges, review the source jobs in <Link href="/verify">Verify</Link>, open Calibration &amp;
            truth and choose Recalibrate. This needs eight jobs with estimates and marks prior decisions stale.
            Shop adjustments are separate.
          </span>
        </p>
        <h3>Historical records by source</h3>
        <Facts values={legacy.sources} />
        <AdjustmentLinks legacy={legacy} />
        <SourceData label="Inspect all affected decision IDs, versions and hashes" value={legacy} />
      </section>
      {!!unknown.length && (
        <form className="desk-panel desk-stack" onSubmit={quarantine}>
          <h2>Quarantine historical results</h2>
          <p className="desk-warning">
            This holds {unknown.length} unresolved decisions, including older prices already marked stale. Existing
            public links close. You can still inspect the originals. Recheck the part before sharing, exporting or
            approving a price.
          </p>
          <Field label="Reason for quarantine">
            <input name="reason" required maxLength={160} dir="auto" />
          </Field>
          <label className="desk-check">
            <input type="checkbox" required />I reviewed the affected decisions and approve marking them stale.
          </label>
          <Problem error={op.error} />
          <div className="desk-actions">
            <Save busy={op.busy} label="Quarantine affected results" />
          </div>
        </form>
      )}
    </div>
  );
}
