"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useAuth } from "@/components/ui/auth-provider";
import { isCustomerWriter } from "../viewer-access";
import { useShell } from "../shell";
import { R } from "../routes";
import { Back, Badge, DownloadFile, Empty, Field, Problem, Save, ScreenTitle, Waiting } from "./components";
import { useOperation, useRead } from "./data";
import { age, safeId, stamp, titleCase, type Action, type Usage } from "./domain";
import { PlanGuide } from "./plan-guide";
import { PlanStart } from "./plan-start";
import { QuantityCheck } from "./plan-quantity-check";
import { QuantityHistory } from "./plan-quantity-history";
import type { SavedQuantity } from "./plan-quantity-scenario";
import { useUsageRefresh } from "./use-usage-refresh";
import { Pilot } from "./plan-pilot";
import { Worksheets } from "./plan-worksheets";
import { PlanFields } from "./plan-fields";
import { PlanReportView } from "./plan-report";
import {
  canSaveScenario,
  savedPath,
  scenarioEndpoint as endpoint,
  sectors,
  validScenarioName,
  type EditField,
  type Inputs,
  type Saved,
  type Sector,
  type Simulation,
  type Summary,
} from "./simulation";
import "./planning.css";

const samplePath = (sector: Sector, usage?: string | null) =>
  R.plan + "?example=" + sector + (usage ? "&usage=" + encodeURIComponent(usage) : "");
function useWritable() {
  const { organization, checkBlocked } = useShell();
  const { user } = useAuth();
  return isCustomerWriter(user?.role, organization?.org_role, checkBlocked);
}

function Exercises({ usage }: { usage: Usage | null }) {
  const examples = useRead<{ id: string; title: string; sector: Sector }[]>("/planning/examples");
  if (!examples.data?.length) return null;
  return (
    <>
      <p className="desk-note">Local practice only. These exercises use invented quantities and prices.</p>
      <div className="plan-examples">
        {(Object.keys(sectors) as Sector[]).map((k) => (
          <section className="desk-panel" key={k}>
            <span className="desk-label">Synthetic example · {sectors[k]}</span>
            <h2>
              {k === "spares"
                ? "Will stock last until the next receipt?"
                : "Will refurbishment fit the shift and budget?"}
            </h2>
            <p>
              {k === "spares"
                ? "Move a delivery forward, check when the crew and machine overlap, then find the most you could pay for a label holder."
                : "See how many attempts it takes to make usable pairs. Change the shift length and find the highest refurbishment fee that meets the target."}
            </p>
            <div className="desk-actions">
              <Link href={samplePath(k, usage?.id)} className="btn ink">
                Try {sectors[k].toLowerCase()}
              </Link>
            </div>
          </section>
        ))}
      </div>
      <section className="desk-panel plan-exercises">
        <h2>More planning exercises</h2>
        <ul className="desk-list">
          {examples.data.map((row) => (
            <li key={row.id}>
              <Link
                href={
                  R.plan +
                  "?exercise=" +
                  encodeURIComponent(row.id) +
                  (usage ? "&usage=" + encodeURIComponent(usage.id) : "")
                }
              >
                {row.title}
              </Link>
              <small>{row.id.startsWith("portfolio-") ? "Portfolio" : sectors[row.sector]}</small>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function countLabel(n: number | undefined, noun: string) {
  return String(n ?? 0) + " " + noun + (n === 1 ? "" : "s");
}
function Library({ usage, refresh, writable }: { usage: Usage | null; refresh: () => void; writable: boolean }) {
  const [exceptions, issues] = useState(false);
  const [offset, skip] = useState(0);
  const results = useRead<{
    scenarios?: Summary[];
    exceptions?: Summary[];
    blocked_on_page?: number;
    open_on_page?: number;
    corrections_on_page?: number;
  }>("/planning/" + (exceptions ? "exceptions" : "scenarios") + "?offset=" + offset + "&limit=25");
  const [owner, search] = useState("");
  const [overdue, filter] = useState(false);
  const rows = exceptions
    ? results.data?.exceptions?.filter(
        (r) =>
          (!overdue || r.overdue) &&
          [r.title, r.exception?.owner, r.exception?.escalation, r.exception?.category].some((v) =>
            v?.toLowerCase().includes(owner.trim().toLowerCase()),
          ),
      )
    : results.data?.scenarios;
  return (
    <>
      <ScreenTitle
        title="Planning"
        subtitle="Check stock or production starts with your own quantities. No supplier prices needed."
      />
      {usage && (
        <div className="desk-note">
          Reference only · {usage.design.part_number} · {usage.site} · v{usage.version}
          <Link href={R.queue + "?usage=" + usage.id}>Back to decision</Link>
        </div>
      )}
      <QuantityCheck usage={usage} refresh={refresh} writable={writable} />
      <section className="desk-panel plan-start">
        <h2>Start a full simulation</h2>
        <p>
          Check stock movements or tool life alongside costs and a shared equipment schedule.
          Start with one part or one size. Leave unknown prices blank.
        </p>
        {usage?.active === false ? (
          <p className="desk-warning">Choose an active reference to start a simulation.</p>
        ) : (
          <div className="desk-actions">
            {(Object.keys(sectors) as Sector[]).map((sector) => (
              <Link
                key={sector}
                href={R.plan + "?new=" + sector + (usage ? "&usage=" + encodeURIComponent(usage.id) : "")}
                className="btn"
              >
                Plan {sectors[sector].toLowerCase()}
              </Link>
            ))}
          </div>
        )}
      </section>
      <Exercises usage={usage} />
      {usage && <p className="desk-note">The library includes saved simulations across all uses you can read.</p>}
      <nav className="desk-selector" aria-label="Scenario library">
        {["Saved scenarios", "Exceptions"].map((label, i) => (
          <button
            key={label}
            aria-pressed={exceptions === (i === 1)}
            type="button"
            onClick={() => {
              skip(0);
              issues(i === 1);
            }}
          >
            {label}
          </button>
        ))}
      </nav>
      {results.loading && <Waiting />}
      <Problem error={results.error} retry={results.retry} />
      {exceptions && !!results.data?.exceptions?.length && (
        <section className="desk-panel">
          <Field label="Find owner or escalation contact">
            <input type="search" value={owner} onChange={(e) => search(e.target.value)} />
          </Field>
          <label className="desk-check">
            <input type="checkbox" checked={overdue} onChange={(e) => filter(e.target.checked)} />
            Needs escalation
          </label>
          <p aria-live="polite">
            {rows?.length} of {results.data.exceptions.length} on this page · overdue follows the saved review
            day
          </p>
          {!rows?.length && (
            <button
              className="btn sm"
              onClick={() => {
                search("");
                filter(false);
              }}
            >
              Clear exception filters
            </button>
          )}
        </section>
      )}
      {rows && rows.length === 0 && !results.data?.exceptions?.length && (
        <Empty title={exceptions ? "No exceptions here" : "No saved scenarios here"}>
          <p>
            {exceptions
              ? "Only full planning simulations track exceptions. Quantity checks do not create them."
              : "Quick checks are temporary. Saved scenarios appear here."}
          </p>
        </Empty>
      )}
      {rows && rows.length > 0 && (
        <section className="desk-panel ph-no-capture" data-private>
          {exceptions && (
            <p>
              {countLabel(results.data?.blocked_on_page, "held scenario")} on this page ·{" "}
              {countLabel(results.data?.open_on_page, "open exception")} · {results.data?.corrections_on_page}{" "}
              reopened
            </p>
          )}
          <ul className="desk-list">
            {rows.map((row) => (
              <li key={row.id}>
                <div className="desk-spread">
                  {row.integrity === false ? (
                    <b dir="auto">
                      {row.title} · v{row.version}
                    </b>
                  ) : (
                    <Link href={savedPath(row.id)} dir="auto">
                      {row.title} · v{row.version}
                    </Link>
                  )}
                  <span>
                    Simulation only ·{" "}
                    {row.quantity_kind === "stock" ? "Stock shortage"
                      : row.quantity_kind === "pairs" ? "Starts for usable pairs" : sectors[row.sector]}{" "}
                    · {age(row.updated_at)}
                  </span>
                  <Badge
                    status={
                      row.integrity === false || row.held_sources?.length || (row.stale && !row.quantity_kind)
                        ? "hold"
                        : row.stale
                          ? "superseded"
                          : row.status
                    }
                  />
                </div>
                <p>
                  {row.stale && row.integrity && !row.quantity_kind
                    ? "This saved result is out of date. Open the scenario to check its assumptions."
                    : row.summary}
                </p>
                {row.exception && (
                  <>
                    <p>
                      <b>
                        {row.exception.owner} · {row.exception.state}
                      </b>{" "}
                      · {row.exception.reason}
                    </p>
                    {row.overdue && (
                      <p className="desk-warning">
                        Needs escalation to {row.exception.escalation}. Open this version and assign the
                        follow-up under Exception owner and follow-up.
                      </p>
                    )}
                    <p>
                      {row.exception.action} · Due day {row.exception.due_day} · Escalate to{" "}
                      {row.exception.escalation}
                    </p>
                    <small>
                      {titleCase(row.exception.category ?? "pending_evidence")} ·{" "}
                      {countLabel(row.observed_revisions, "revision")} ·{" "}
                      {countLabel(row.observed_corrections, "correction")}
                      {row.overdue ? " · Overdue" : ""}
                      {row.resolution_seconds != null
                        ? " · Closed in " + Math.round(row.resolution_seconds) + " seconds"
                        : ""}
                    </small>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="desk-actions">
        {offset > 0 && (
          <button className="btn" onClick={() => skip((n) => n - 25)}>
            Previous
          </button>
        )}
        {(results.data?.exceptions ?? results.data?.scenarios)?.length === 25 && (
          <button className="btn" onClick={() => skip((n) => n + 25)}>
            Next
          </button>
        )}
      </div>
    </>
  );
}

function SavedReview({
  item,
  usage,
  reload,
  changed,
}: {
  item: Saved;
  usage: Usage | null;
  reload: () => void;
  changed: boolean;
}) {
  const action = useOperation();
  const writable = useWritable();
  const [match, report] = useState<{ matches: boolean; stale: boolean } | null>(null);
  const latest = item.version === item.latest_version;
  const blocked = item.review_state === "rejected" || item.review_state === "lapsed";
  const roles = item.pending_reviews.filter((role) =>
    usage?.permissions.includes((role === "sourcing" ? "purchasing" : role) as Action),
  );
  function replay() {
    void action.run(
      () =>
        action.submit<{ matches: boolean; stale: boolean }>(
          endpoint(item.id) + "/replay?version=" + item.version,
          {},
        ),
      report,
    );
  }
  function review(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    void action.run(
      () =>
        action.submit(endpoint(item.id) + "/reviews", {
          expected_version: item.version,
          input_sha256: item.input_sha256,
          role: data.get("role"),
          decision: data.get("decision"),
          reason: data.get("reason"),
          valid_days: Number(data.get("days")),
        }),
      reload,
    );
  }
  return (
    <section className="desk-panel">
      <div className="desk-spread">
        <h2>Saved version {item.version}</h2>
        <small>{stamp(item.updated_at)}</small>
      </div>
      <div className="desk-actions">
        {item.version > 1 && (
          <Link className="btn sm" href={savedPath(item.id, item.version - 1)}>
            Previous version
          </Link>
        )}
        {!latest && (
          <Link className="btn sm" href={savedPath(item.id)}>
            Latest version
          </Link>
        )}
        <button className="btn sm" onClick={replay} disabled={action.busy}>
          Replay version {item.version}
        </button>
        {latest &&
          !changed &&
          !item.stale &&
          !blocked &&
          item.report.sector.scope_eligible !== false &&
          !item.report.sector.process_review &&
          item.report.sector.reference_matches !== false && (
            <DownloadFile
              label="Review packet"
              path={
                endpoint(item.id) + "/packet?version=" + item.version + "&review_sha256=" + item.review_sha256
              }
            />
          )}
      </div>
      {changed && (
        <p className="desk-warning">
          The draft differs from the saved version. Reset assumptions to review the saved packet, or have the
          owner save a new version.
        </p>
      )}
      {match && (
        <p role="status" className={match.matches && !match.stale ? "desk-note" : "desk-warning"}>
          {match.matches
            ? "Inputs and outputs match this saved version."
            : "Replay differs from the saved result. Keep this decision on hold."}
          {match.matches && match.stale && " This result is still on hold."}
        </p>
      )}
      <Problem error={action.error} />
      {item.usage_id && (
        <>
          <h3>Internal scenario reviews</h3>
          {item.review_state === "reviewed" ? (
            <p className="desk-note">
              Three internal reviews recorded. This simulation cannot authorize release.
            </p>
          ) : (
            <p>These reviews have no effect on supplier release or engineering approval.</p>
          )}
          {blocked && (
            <p className="desk-warning">
              {item.review_state === "rejected"
                ? "A reviewer rejected this version."
                : "A review expired or its reviewer lost access."}{" "}
              Resolve the issue and save a new version before requesting fresh reviews.
            </p>
          )}
          <details className="desk-fold">
            <summary>Calculation and review fingerprints</summary>
            {(
              [
                ["Inputs and sources", item.input_sha256],
                ["Result", item.result_sha256],
                ["Review record", item.review_sha256],
              ] as const
            ).map(([label, value]) => (
              <div className="desk-source" key={label}>
                {label} · SHA-256 <code>{value}</code>
              </div>
            ))}
          </details>
          {item.reviews.map((r) => (
            <p key={r.role}>
              {titleCase(r.role)} · {r.decision} by member {r.reviewer} · {r.reason} ·{" "}
              {r.current ? "Until " + stamp(r.expires_at) : "No longer current"}
            </p>
          ))}
          {item.pending_reviews.length > 0 && <p>Pending · {item.pending_reviews.join(", ")}</p>}
          {latest && !changed && !blocked && item.can_review && writable && roles.length > 0 && (
            <form className="desk-form" onSubmit={review}>
              <div className="desk-grid">
                <Field label="Planning role">
                  <select name="role">
                    {roles.map((r) => (
                      <option key={r} value={r}>
                        {titleCase(r)}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Review outcome">
                  <select name="decision" defaultValue="" required>
                    <option value="">Select</option>
                    <option value="reviewed">Reviewed for simulation</option>
                    <option value="rejected">Reject</option>
                  </select>
                </Field>
                <Field label="Reason">
                  <input name="reason" required maxLength={160} />
                </Field>
                <Field label="Valid days">
                  <input type="number" min="1" max="365" name="days" required />
                </Field>
              </div>
              <div>
                <Save label="Record scenario review" busy={action.busy} />
              </div>
            </form>
          )}
        </>
      )}
    </section>
  );
}

type Example = Simulation & { title: string };
function NewScenario({
  sector, usage, refresh, writable,
}: {
  sector: Sector;
  usage: Usage | null;
  refresh: () => void;
  writable: boolean;
}) {
  const [start, preview] = useState<Example>();
  if (start) return <Model start={start} guided={false} usage={usage} refresh={refresh} fromForm />;
  return <PlanStart sector={sector} usage={usage} refresh={refresh} writable={writable} complete={preview} />;
}

function Model({
  start,
  guided,
  saved,
  usage,
  reload,
  refresh,
  fromForm = false,
}: {
  start: Example;
  guided: boolean;
  saved?: Saved;
  usage: Usage | null;
  reload?: () => void;
  refresh: () => void;
  fromForm?: boolean;
}) {
  const router = useRouter();
  const writable = useWritable();
  const request = useOperation();
  const [result, setResult] = useState<Simulation>(start);
  const [prior, compare] = useState<Simulation>();
  const [dirty, mark] = useState(false);
  const [pilotEdit, pendingPilot] = useState(false);
  const [sheetEdit, pendingSheet] = useState(false);
  const [generation, bump] = useState(0);
  const fieldRef = useRef<EditField>(null);
  const [panel, select] = useState(fromForm ? "result" : "assumptions");
  const output = useRef<HTMLDivElement>(null);
  const [title, name] = useState(start.title);
  const [reset, confirm] = useState(false);
  const historical = !!saved && saved.version !== saved.latest_version;
  const linked = usage ? { usage_id: usage.id, usage_version: usage.version } : {};
  const missingLink = !!usage && (usage.id !== result.usage_id || usage.version !== result.usage_version);
  const canSave = canSaveScenario(writable, usage, historical);
  const held = !!saved?.stale && !prior;
  const mustRun = dirty || pilotEdit || sheetEdit || missingLink || held;
  useEffect(() => {
    if (!fromForm) return;
    output.current?.focus({ preventScroll: true });
    output.current?.scrollIntoView({ block: "start" });
  }, [fromForm]);
  useEffect(() => {
    if (request.error && [403, 404, 409].includes(request.error.status)) refresh();
  }, [request.error, refresh]);
  function openPanel(next: "assumptions" | "result") {
    select(next);
    requestAnimationFrame(() => {
      if (window.matchMedia("(max-width: 900px)").matches) {
        const target = document.querySelector<HTMLElement>(
          next === "result" ? ".plan-output" : ".plan-controls",
        );
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: "start" });
      }
    });
  }
  function applied(value: Simulation) {
    compare(result);
    setResult(value);
    pendingPilot(false);
    pendingSheet(false);
    mark(false);
    bump((n) => n + 1);
    confirm(false);
  }
  function preview(values: Inputs, guidedTrial = false) {
    void request.run(
      () =>
        request.submit<Simulation>("/planning/preview", { sector: start.sector, inputs: values, ...linked }),
      (value) => {
        applied(value);
        if (!guidedTrial) openPanel("result");
      },
    );
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (mustRun || !canSave || !validScenarioName(title)) return;
    const body = { inputs: result.inputs, title: title.trim(), preview_sha256: result.input_sha256 };
    const complete = (record: Saved) => router.replace(savedPath(record.id, record.version));
    if (saved) {
      void request.run(
        () =>
          request.submit<Saved>(endpoint(saved.id) + "/revisions", {
            ...body,
            expected_version: saved.version,
            usage_version: usage?.version,
          }),
        (record) => {
          if (location.search === new URL(savedPath(record.id, record.version), location.href).search)
            reload?.();
          else complete(record);
        },
      );
    } else
      void request.send<Saved>("/planning/scenarios", { ...body, ...linked, sector: start.sector }, complete);
  }
  function clear() {
    if (!reset) {
      confirm(true);
      return;
    }
    setResult(start);
    pendingPilot(false);
    compare(undefined);
    bump((n) => n + 1);
    mark(false);
    name(start.title);
    request.clear();
    confirm(false);
    select("assumptions");
  }
  const scope = usage
    ? usage.design.part_number + " · " + usage.site + " · v" + usage.version
    : "No controlled reference";
  return (
    <>
      <Back href={R.plan + (usage ? "?usage=" + usage.id : "")} label="Planning" />
      <ScreenTitle
        title={start.title}
        subtitle={sectors[start.sector] + " · " + scope}
        actions={<Badge status="simulation only" />}
      />
      <p className="desk-note">
        {guided && "This practice plan uses invented inputs. "}
        A simulation cannot order parts, approve tooling, book a shift or post savings.
      </p>
      {!!saved?.held_sources?.length && (
        <p className="desk-warning">
          On hold ·{" "}
          {saved.held_sources
            .map((k) => (k === "quality_cases" ? "Lot inspection" : titleCase(k)))
            .join(", ")}
          . Resolve the source issue before recording a review.
        </p>
      )}
      {saved?.reprice && (
        <p className="desk-warning">
          This older fee limit omitted individual option charges. Run the scenario again and save a new
          version before using that amount.
        </p>
      )}
      {saved?.recheck_portfolio && (
        <p className="desk-warning">
          This older result used an outdated portfolio or inventory check. Run the saved inputs again before
          using the figures or requesting reviews.
        </p>
      )}
      {saved?.recheck_industrial && (
        <p className="desk-warning">
          Recheck the source, lot and calendar site. Confirm the plant has enough free time for each job and its setup.
          Run the assumptions again and save a new version before comparing prices.
        </p>
      )}
      {saved?.recheck_footwear && (
        <p className="desk-warning">
          Recheck weekly demand, fixture assignments, shift time and transfer evidence. Verify material
          availability, reservations and bid coverage. Run again and save a new version before using the result.
        </p>
      )}
      {saved?.stale &&
        saved.usage_id &&
        !historical &&
        !saved.recheck_footwear &&
        !saved.recheck_industrial &&
        !saved.recheck_portfolio &&
        !saved.reprice &&
        !saved.held_sources?.length && (
          <p className="desk-warning">
            The saved reference is out of date. Its earlier reviews cannot be used. Inspect the current
            requirements and run a new simulation.
          </p>
        )}
      {missingLink && (
        <p className="desk-warning">
          The results use a different reference. Check the current requirements and run the scenario again.
        </p>
      )}
      {usage?.active === false && (
        <p className="desk-warning">This reference is inactive. You cannot save or review a change.</p>
      )}
      {usage && saved?.held_sources?.includes("quality_cases") && (
        <Link className="desk-back" href={R.quality + "?usage=" + usage.id}>
          Inspect this lot
        </Link>
      )}
      {usage && (
        <Link className="desk-back" href={R.queue + "?usage=" + usage.id}>
          Inspect referenced requirements
        </Link>
      )}
      {historical && (
        <p className="desk-warning">Viewing past assumptions. Open the latest version to save a change.</p>
      )}
      {saved && reload && (
        <SavedReview
          item={saved}
          usage={usage}
          reload={reload}
          changed={
            dirty ||
            pilotEdit ||
            sheetEdit ||
            missingLink ||
            usage?.active === false ||
            result.input_sha256 !== saved.input_sha256 ||
            title !== saved.title
          }
        />
      )}
      <Worksheets
        plan={result}
        linked={linked}
        request={request}
        apply={applied}
        disabled={dirty || pilotEdit}
        historical={historical}
        held={held}
        pending={pendingSheet}
      />
      {sheetEdit && (
        <p className="desk-warning" role="status">
          A worksheet is pending. Preview or discard it before saving. The results below are unchanged.
        </p>
      )}
      <Pilot
        key={generation}
        plan={result}
        saved={saved}
        usage={usage}
        preview={(values) => preview(values, true)}
        writable={canSave}
        busy={request.busy || sheetEdit}
        dirty={dirty}
        pending={pendingPilot}
      />
      {pilotEdit && <Problem error={request.error} />}
      {pilotEdit && (
        <p role="status" className="desk-warning">
          A pilot change is pending. Run the estimate or compare the file before saving or reviewing.
          <button
            className="btn sm"
            type="button"
            disabled={request.busy}
            onClick={() => {
              pendingPilot(false);
              bump((n) => n + 1);
              request.clear();
            }}
          >
            Discard pilot changes
          </button>
        </p>
      )}
      {guided && (
        <PlanGuide
          plan={result}
          preview={(values) => preview(values, true)}
          busy={request.busy || pilotEdit || sheetEdit}
          dirty={dirty}
        />
      )}
      <div className="desk-selector plan-mobile">
        <button type="button" aria-pressed={panel === "assumptions"} onClick={() => openPanel("assumptions")}>
          Assumptions
        </button>
        <button type="button" aria-pressed={panel === "result"} onClick={() => openPanel("result")}>
          Results{dirty ? " · previous" : ""}
        </button>
      </div>
      <div className="plan-layout" data-page={panel}>
        <div className="desk-stack plan-controls" tabIndex={-1} role="region" aria-label="Edit assumptions">
          <div className="desk-panel" inert={pilotEdit || sheetEdit}>
            <PlanFields
              fieldRef={fieldRef}
              key={generation}
              savedVersion={saved?.version}
              historical={historical}
              plan={result}
              preview={preview}
              mark={() => mark(true)}
              busy={request.busy}
              dirty={dirty}
            />
            {!pilotEdit && !sheetEdit && <Problem error={request.error} />}
            <div className="desk-actions">
              <button className="btn sm" onClick={clear} disabled={request.busy}>
                {reset ? "Discard changes" : "Reset assumptions"}
              </button>
              {reset && (
                <button className="btn ghost sm" onClick={() => confirm(false)}>
                  Keep editing
                </button>
              )}
            </div>
          </div>
        </div>
        <div className="desk-stack plan-output" tabIndex={-1} ref={output} role="region" aria-label="Review results">
          {canSave && (
            <form className="desk-panel plan-save" onSubmit={save}>
              <Field label="Scenario name">
                <input
                  value={title}
                  disabled={request.busy}
                  aria-invalid={!!title && !validScenarioName(title)}
                  required
                  onChange={(e) => name(e.target.value)}
                />
              </Field>
              <Save
                label={saved ? "Save new version" : "Save scenario"}
                disabled={!!mustRun || !validScenarioName(title)}
                busy={request.busy}
              />
              {mustRun && <small>Run the current inputs to enable saving.</small>}
              {title && !validScenarioName(title) && <small role="alert">Enter up to 160 characters on one line.</small>}
              {panel === "result" && !pilotEdit && !sheetEdit && <Problem error={request.error} />}
            </form>
          )}
          {request.error?.status === 409 && saved && (
            <div className="desk-warning" role="alert">
              Another change may affect the reservations or evidence. Check the latest version before saving.
              <a href={savedPath(saved.id)} target="_blank" rel="noopener noreferrer">
                Open latest in a new tab
              </a>
            </div>
          )}
          <PlanReportView
            plan={result}
            prior={prior}
            held={held}
            dirty={dirty}
            edit={
              request.busy || pilotEdit || historical
                ? undefined
                : (path) => {
                    openPanel("assumptions");
                    fieldRef.current?.(path);
                  }
            }
          />
        </div>
      </div>
    </>
  );
}

export function Planning() {
  const writable = useWritable();
  const params = useSearchParams();
  const sector = params.get("example");
  const start = params.get("new");
  const create = start === "spares" || start === "tooling" ? start : null;
  const exercise = params.get("exercise");
  const id = safeId(params.get("scenario"));
  const version = params.get("version");
  const valid =
    ["new", "usage", "example", "exercise", "scenario", "version"].every((key) => params.getAll(key).length <= 1) &&
    (!params.has("new") || (!!create && !sector && !exercise && !id)) &&
    (!params.has("exercise") || (!id && !sector && /^[a-z]+-[a-z0-9-]+$/.test(exercise ?? ""))) &&
    (!params.has("example") || sector === "spares" || sector === "tooling") &&
    (!params.has("version") || (!!id && /^[1-9]\d{0,8}$/.test(version ?? ""))) &&
    (!params.has("scenario") || (!!id && !sector && !params.has("usage"))) &&
    (!params.has("usage") || !!safeId(params.get("usage")));
  const path = valid
    ? id
      ? endpoint(id) + (version ? "?version=" + version : "")
      : exercise
        ? "/planning/examples/" + exercise + "?calculate=true"
        : sector
          ? "/planning/samples/" + sector
          : null
    : null;
  const data = useRead<Example | Saved | SavedQuantity>(path);
  const quantity = data.data && "quantity_kind" in data.data ? data.data : null;
  const related = id ? data.data?.usage_id : safeId(params.get("usage"));
  const reference = useRead<Usage>(valid && related ? "/usages/" + related : null);
  useUsageRefresh(reference.data, reference.revalidate, !valid || !related);
  if (!valid)
    return (
      <Empty title="Invalid scenario link">
        <Link href={R.plan}>Open planning</Link>
      </Empty>
    );
  const status = reference.error?.status;
  const interrupted = status != null && (status === 0 || status === 429 || status >= 500);
  if (data.error || (reference.error && !interrupted))
    return (
      <>
        <Back href={R.plan} label="Planning" />
        <Problem error={data.error} retry={data.retry} />
        <Problem error={reference.error} retry={reference.retry} />
      </>
    );
  if (data.loading || reference.loading) return <Waiting label="Opening planning…" />;
  return (
    <>
      <Problem error={reference.error} retry={reference.revalidate} />
      {/* Preserve the draft while a read is interrupted. A denied read above discards it. */}
      <div hidden={interrupted} className="ph-no-capture" data-private>
        {create ? (
          <NewScenario
            key={[create, related].join("/")}
            sector={create}
            usage={reference.data}
            refresh={reference.revalidate}
            writable={writable}
          />
        ) : quantity ? (
          <QuantityHistory
            key={[path, quantity.version].join("/")}
            item={quantity}
            usage={reference.data}
            refresh={related ? reference.revalidate : data.revalidate}
            writable={writable}
          />
        ) : data.data && !("quantity_kind" in data.data) ? (
          <Model
            key={[path, related, version].join("/")}
            start={data.data}
            guided={!!sector && !related}
            usage={reference.data}
            saved={id ? (data.data as Saved) : undefined}
            reload={data.retry}
            refresh={reference.revalidate}
          />
        ) : (
          <Library key={related} usage={reference.data} refresh={reference.revalidate} writable={writable} />
        )}
      </div>
    </>
  );
}
