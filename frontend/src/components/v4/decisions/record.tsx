"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { RefreshCw } from "lucide-react";
import { useShell } from "../shell";
import { processName } from "../process-names";
import { R } from "../routes";
import { Access, Reviews, ReviewTrail } from "./authority";
import { Back, Badge, Problem, Save, Waiting } from "./components";
import { useOperation, useRead } from "./data";
import {
  age,
  dueLabel,
  exactMoney,
  requiredInputs,
  stamp,
  visibleEstimate,
  type Decision,
  type History,
  type Member,
  type Usage,
} from "./domain";
import { Difference, Facts, SourceData } from "./facts";
import { Geometry } from "./geometry";
import { EngineeringReview, type Inspection } from "./engineering-review";
import { EditRequirements, Register } from "./requirements";
import { activeDecision } from "./batch";

function Run({ row, done }: { row: Usage; done: (s: string) => void }) {
  const { busy, error, send } = useOperation();
  const missing = requiredInputs(row.requirements);
  const replacing = activeDecision(row);
  function calculate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void send(
      "/usages/" + row.id + "/decisions",
      { expected_version: row.version, expected_decision_id: replacing, rerun: true },
      () => done("Calculation recorded. Check the selected route and review requirements."),
    );
  }
  if (missing.length) return <p>To calculate, add {missing.join(", ")} in requirements.</p>;
  return (
    <form className="desk-form" onSubmit={calculate}>
      {replacing && (
        <label className="desk-check">
          <input required type="checkbox" />I understand a new calculation supersedes this snapshot and its
          signatures.
        </label>
      )}
      <Problem error={error} />
      <div>
        <Save label={replacing ? "Recalculate this use" : "Calculate this use"} busy={busy} />
      </div>
    </form>
  );
}

function HistoricalDecision({ decision }: { decision: Decision }) {
  const estimate = visibleEstimate(decision.snapshot);
  return (
    <details className="desk-fold">
      <summary>
        v{decision.version} · {stamp(decision.created_at)} · {decision.status}
      </summary>
      <p>
        Snapshot <code>{decision.snapshot_hash}</code>
      </p>
      <p>
        Calculated by member {decision.author} · Engine {decision.snapshot?.engine_version}
      </p>
      {estimate && (
        <div className="desk-note">
          Historical output · {processName(estimate.process)} · {estimate.quantity} units ·{" "}
          {exactMoney(estimate.unit_cost_usd, "USD")} each
        </div>
      )}
      {decision.blockers.length > 0 && <p>{decision.blockers.join(" · ")}</p>}
      <ReviewTrail decision={decision} />
      <SourceData value={decision.snapshot} label="Frozen inputs and results" />
    </details>
  );
}

function Revisions({ row, history }: { row: Usage; history: History }) {
  return (
    <section className="desk-panel">
      <h2>Revision history</h2>
      <p>
        Compare each set of requirements with v{row.version}. A past calculation shows the original inputs and its
        current eligibility.
      </p>
      {history.requirements.map((r) => (
        <details className="desk-fold" key={r.version}>
          <summary>
            Requirements v{r.version} · {stamp(r.created_at)}
          </summary>
          <p>
            Member {r.author} · <code>{r.requirements_hash}</code>
          </p>
          <Difference before={r.requirements} after={row.requirements} />
          <SourceData value={r.requirements} />
        </details>
      ))}
      <h3>Decisions and signatures</h3>
      {!history.decisions.length && <p>No calculations yet.</p>}
      {history.decisions.map((d) => (
        <HistoricalDecision key={d.id} decision={d} />
      ))}
    </section>
  );
}

function Overview({ row, done }: { row: Usage; done: (s: string) => void }) {
  const req = row.requirements;
  const price = row.estimate;
  const decision = row.decision;
  const route = visibleEstimate(decision?.snapshot);
  const reasons = [route?.dfm_blockers, route?.missing_operations, price?.exclusions].flatMap((lines) =>
    Array.isArray(lines) ? lines : [],
  );
  return (
    <section className="desk-panel">
      <div className="desk-spread">
        <h2>{processName(req.process) || "Process unknown"}</h2>
        <span>{req.quantity ? req.quantity.toLocaleString() + " units" : "Lot size unknown"}</span>
      </div>
      <div className="desk-cost">
        <strong>{exactMoney(price?.unit_cost_usd, "USD")}</strong>
        <span>{price ? "Estimated USD each" : row.price_reason || "No current estimate"}</span>
      </div>
      {decision && (
        <p>
          Engine {decision.snapshot?.engine_version} · {age(decision.created_at)} · {stamp(decision.created_at)}
        </p>
      )}
      {!!reasons.length && (
        <ul className="desk-warning">
          {reasons.map((r, i) => (
            <li key={i}>{String(r)}</li>
          ))}
        </ul>
      )}
      {req.process === "weldment_fab" && (
        <p>Declared worksheet per assembly. Validate the lot and shop method with the fabricator before use.</p>
      )}
      {route?.operation_scope && (
        <details className="desk-fold">
          <summary>Operation coverage and sources</summary>
          <Facts values={route.operation_scope} />
        </details>
      )}
      <p>
        Changing the lot, process, material, tolerances or other requirements needs a fresh calculation and review.
      </p>
      {(row.requirements.quality || decision?.quality?.required || decision?.quality?.blocked) && (
        <div className="desk-note">
          <b>Lot inspection</b>
          {row.requirements.quality && (
            <p>
              Lot <bdi>{row.requirements.quality.lot}</bdi> · <bdi>{row.requirements.quality.specification}</bdi> ·{" "}
              {row.requirements.quantity} units
            </p>
          )}
          <Link href={R.quality + "?usage=" + row.id}>Review quality evidence</Link>
        </div>
      )}
      <div className={row.blockers.length ? "desk-warning" : "desk-note"}>
        <b>{row.next_action}</b>
        {row.blockers.map((r) => (
          <p key={r}>{r}</p>
        ))}
        {!row.blockers.length && (
          <p>Internal reviews complete. Check facility, recipient and scope before releasing any data.</p>
        )}
      </div>
      <div className="desk-actions">
        {decision?.release_ready && row.permissions.includes("release") && (
          <Link href={R.sourcing + "?usage=" + row.id} className="btn ink">
            Review supplier access
          </Link>
        )}
        {decision?.release_ready && row.permissions.includes("write") && (
          <Link className="btn" href={R.ledger + "?entry=" + row.id}>
            Record price evidence
          </Link>
        )}
        <Link href={R.plan + "?usage=" + row.id} className="btn sm">
          Plan a scenario
        </Link>
      </div>
      <p>
        Owner · <b dir="auto">{row.owner_label}</b> · Assigned to{" "}
        <b dir="auto">{row.assignee_label ?? row.owner_label}</b> · {dueLabel(row.due_date)}
      </p>
      {row.permissions.length === 1 && (
        <p className="desk-note">Read only. Contact {row.owner_label} to request a change.</p>
      )}
      {decision && (
        <>
          <div className="desk-source">
            Snapshot SHA-256 <code>{decision.snapshot_hash}</code>
          </div>
          <SourceData label="Calculation inputs, route breakdowns and exclusions" value={decision.snapshot} />
        </>
      )}
      {row.active && row.permissions.includes("write") && <Run row={row} done={done} />}
    </section>
  );
}

type Tab = "decision" | "engineering" | "requirements" | "history" | "access";
type Props = { id: string; back: string; created: (row: Usage) => void };

export function RecordView({ id, back, created }: Props) {
  const params = useSearchParams();
  const { organization } = useShell();
  const base = "/usages/" + id;
  const [revision, bump] = useState(0);
  const data = useRead<Usage>(base, revision);
  const row = data.data;
  const [tab, pickTab] = useState<Tab>("decision");
  const [mode, setMode] = useState<"view" | "edit" | "copy">("view");
  const [message, report] = useState("");
  const [geometry, showGeometry] = useState(false);
  const [inspection, inspect] = useState<Inspection | null>(null);
  const admin = row?.permissions.includes("admin") ?? false;
  const members = useRead<{ items: Member[] }>(
    admin && (tab === "access" || mode === "edit") ? base + "/members" : null,
    revision,
  );
  const history = useRead<History>(
    row && (tab === "access" || tab === "history" || (tab === "decision" && row.decision))
      ? base + "/history"
      : null,
    revision,
  );
  const title = useRef<HTMLHeadingElement>(null);
  const key = row && [row.id, row.version, revision].join(":");
  useEffect(() => {
    if (key) title.current?.focus({ preventScroll: true });
  }, [key]);
  const { revalidate } = data;
  const { revalidate: approvals } = history;
  const { revalidate: roster } = members;
  const refresh = useCallback(() => {
    revalidate();
    approvals();
    roster();
  }, [revalidate, approvals, roster]);
  useEffect(() => {
    if (!row) return;
    let timer: number;
    const check = () => {
      if (document.visibilityState === "visible" && navigator.onLine) refresh();
    };
    const resume = (event: PageTransitionEvent) => {
      if (event.persisted) check();
    };
    const now = Date.now();
    const deadlines = [
      ...Object.values(row.review_authority ?? {}).map((grant) => grant?.expires_at),
      ...(row.decision?.reviews ?? []).map((event) => event.valid_until),
      row.requirements.valid_to,
      row.design.valid_to,
    ]
      .map((value) => (value ? Date.parse(value) : NaN))
      .filter((end) => end > now);
    if (deadlines.length)
      timer = window.setTimeout(check, Math.min(Math.min(...deadlines) - now + 100, 2_147_483_647));
    window.addEventListener("pageshow", resume);
    window.addEventListener("online", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pageshow", resume);
      window.removeEventListener("online", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [row, refresh]);
  function done(status: string) {
    inspect(null);
    showGeometry(false);
    report(status);
    setMode("view");
    bump((n) => n + 1);
  }
  if (!row)
    return (
      <>
        <Back href={back} />
        <Problem error={data.error} retry={data.retry} />
        {data.loading && <Waiting />}
      </>
    );
  if (mode === "copy" && admin)
    return (
      <Register
        copy={row}
        hash={row.mesh_hash}
        created={created}
        back={R.queue + "?" + params.toString()}
        cancel={() => setMode("view")}
      />
    );
  const limited = row.permissions.includes("write") && row.active;
  const tabs: [Tab, string][] = [
    ["decision", "Decision"],
    ["engineering", "Engineering"],
    ["requirements", "Requirements"],
    ["history", "History"],
  ];
  if (admin) tabs.push(["access", "Access"]);
  return (
    <>
      <header className="desk-record-head">
        <div className="desk-spread">
          <Back href={back} />
          <span className="desk-label" dir="auto">
            {organization?.name} · {row.program} · {row.site}
          </span>
          <Badge status={row.status} />
        </div>
        <div className="desk-spread">
          <h1 ref={title} tabIndex={-1} dir="auto">
            {row.design.part_number} · Rev {row.design.revision} <small>v{row.version}</small>
          </h1>
          <div className="desk-actions">
            {mode === "view" && (
              <button className="btn sm" onClick={() => done("Record refreshed.")}>
                <RefreshCw size={14} aria-hidden />
                Refresh
              </button>
            )}
            <button
              type="button"
              className="btn sm desk-show-drawing"
              aria-pressed={geometry}
              onClick={() => showGeometry(!geometry)}
            >
              {geometry ? "Back to details" : "View geometry"}
            </button>
          </div>
        </div>
      </header>
      <p className="desk-context" dir="auto">
        {row.duty} · {row.occurrence} · {row.variant} · {row.source} · {age(row.source_time)}
      </p>
      {message && (
        <p className="desk-note" role="status">
          {message}
        </p>
      )}
      <div className="desk-split" data-drawing={geometry}>
        <Geometry row={row} inspection={inspection} reset={() => inspect(null)} />
        <div className="desk-stack">
          {mode === "view" && (
            <nav className="desk-selector" aria-label="Use details">
              {tabs.map(([id, label]) => (
                <button
                  type="button"
                  key={id}
                  onClick={() => {
                    inspect(null);
                    pickTab(id);
                    report("");
                  }}
                  aria-pressed={tab === id}
                >
                  {label}
                </button>
              ))}
            </nav>
          )}
          <Problem error={history.error} retry={history.retry} />
          <Problem error={members.error} retry={members.retry} />
          {tab === "engineering" && (
            <EngineeringReview
              row={row}
              key={row.id + "-" + row.version + "-" + revision}
              done={done}
              inspect={(finding) => {
                inspect(finding);
                showGeometry(window.matchMedia("(max-width: 900px)").matches);
              }}
            />
          )}
          {tab === "decision" && (
            <>
              <Overview row={row} done={done} />
              {row.decision && (
                <Reviews row={row} decision={row.decision} history={history.data} done={done} refresh={refresh} />
              )}
            </>
          )}
          {tab === "requirements" &&
            (mode === "edit" && limited ? (
              <EditRequirements
                key={key}
                row={row}
                members={members.data?.items}
                done={(r) => done("Showing requirements v" + r.version + ".")}
                cancel={() => setMode("view")}
              />
            ) : (
              <section className="desk-panel">
                <h2>Requirements · v{row.version}</h2>
                <p>
                  Member {row.author} · {stamp(row.source_time)}
                </p>
                <Facts values={row.requirements} />
                {!Object.keys(row.requirements).length && <p>No requirements supplied yet.</p>}
                <div className="desk-source">
                  Requirements SHA-256 <code>{row.requirements_hash}</code>
                </div>
                <div className="desk-actions">
                  {limited && (
                    <button
                      className="btn ink"
                      onClick={() => {
                        setMode("edit");
                        report("");
                      }}
                    >
                      Edit requirements
                    </button>
                  )}
                  {admin && (
                    <button className="btn" onClick={() => setMode("copy")}>
                      Add another use
                    </button>
                  )}
                  <Link className="btn sm" href={R.uses(row.mesh_hash)}>
                    Uses of this file
                  </Link>
                </div>
              </section>
            ))}
          {tab === "history" && history.data && <Revisions row={row} history={history.data} />}
          {tab === "access" && admin && history.data && members.data && (
            <Access row={row} grants={history.data.grants} members={members.data.items} done={done} />
          )}
          {(history.loading || members.loading) && <Waiting />}
        </div>
      </div>
    </>
  );
}
