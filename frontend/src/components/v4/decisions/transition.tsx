"use client";

import Link from "next/link";
import { useState } from "react";
import { useAuth } from "@/components/ui/auth-provider";
import { R } from "../routes";
import { useShell } from "../shell";
import { Back, DownloadFile, Empty, Field, Problem, Save, ScreenTitle, Waiting } from "./components";
import { useOperation, useRead } from "./data";
import { annualAmount, annualPrice, annualTotal, units, type AnnualPrice } from "./annual-spend";

type Annual = AnnualPrice & {
  usage_id: string;
  part_number: string;
  revision: string;
  site: string;
  version: number;
  occurrence: string;
  year: number | null;
  basis: string | null;
  units: number | string | null;
  reason: string | null;
};

type Candidate = Pick<Annual, "usage_id" | "part_number" | "revision" | "site" | "occurrence" | "version"> & {
  program: string;
  variant: string;
  duty: string;
  active: boolean;
  demand: Annual | null;
};
type Source = {
  mesh_hash: string;
  legacy_ids: Record<string, string[]>;
  filenames: string[];
  units: number | string | null;
  usd: string | null;
  choices: Candidate[];
  usage_id: string | null;
  reviewed: boolean;
  reason: string | null;
};

type Spend = { units: number | string; usd: string };
type Portfolio = {
  rows: Annual[];
  held: number;
  totals: Record<string, Spend & { priced_units: number | string }>;
};
type Inventory = {
  digest: string;
  source_counts: Record<string, number>;
  hashes: number;
  declared_flat_units: number | string;
  declared_flat_usd: string;
  priced_contexts: number;
};
type Report = {
  mode: "individual" | "shadow" | "enabled" | "frozen";
  legacy: Inventory;
  journal: Inventory;
  journal_valid: boolean;
  rollback_safe: boolean;
  blocked: number;
  pending: number;
  digest: string;
  version: number;
  unresolved: Spend & { hashes: number };
  mapped: Spend & { hashes: number };
  rows: Source[];
  events: { sequence: number; actor: number; action: string; reason: string }[];
};

const endpoint = "/usages/transition";
const modes = {
  individual: "Individual file controls",
  shadow: "Comparing old and new records",
  enabled: "Controlled requirements enabled",
  frozen: "Changes paused",
};
const actions = {
  capture: [
    "Capture source records",
    "Save original IDs for review. Changed sources retain their previous values in the journal.",
  ],
  review: ["Save source review", "Explain how you checked the original quantities, price and drawing."],
  enable: [
    "Enable controlled requirements",
    "This stops file-only requirement edits across this organization. Unresolved files receive no usage or demand.",
  ],
  freeze: [
    "Pause changes",
    "Pause edits, calculations and supplier releases during recovery. Access withdrawals remain available.",
  ],
  replay: [
    "Replay journal",
    "Verify recorded changes and resume comparison. Keep existing controlled records and their protections.",
  ],
  rollback: [
    "Restore individual controls",
    "Reopen edits to unresolved file records. Existing controlled files stay protected.",
  ],
};
type Action = keyof typeof actions;

function count(n: number, word: string, many = word + "s") {
  return n + " " + (n === 1 ? word : many);
}

function money(usd: string | null) {
  return usd === null ? "Price unknown" : "USD " + usd;
}

function Reference({ value }: { value: Candidate }) {
  return (
    <div>
      <b dir="auto">
        {value.part_number} · Rev {value.revision} · {value.site}
      </b>
      <span className="desk-sub" dir="auto">
        {value.program} · {value.occurrence} · {value.variant} · {value.duty} · v{value.version}
      </span>
      {value.demand ? (
        <span className="desk-sub" dir="ltr">
          {value.demand.year} · {units(value.demand.units)} · {annualAmount(value.demand.usd)}
          {value.demand.reason && " · Held for " + value.demand.reason.replaceAll("_", " ")}
        </span>
      ) : (
        <span className="desk-sub">No demand year recorded</span>
      )}
    </div>
  );
}

function Change({
  report,
  action,
  source,
  refresh,
}: {
  report: Report;
  action: Action;
  source?: Source;
  refresh: () => void;
}) {
  const op = useOperation();
  const [selected, choose] = useState("");
  const picked = source?.choices.find((c) => c.usage_id === selected);
  const compared = picked?.demand;
  const different =
    source?.units &&
    compared &&
    (source.units !== compared.units || (source.usd && compared.usd && source.usd !== compared.usd));
  const [title, help] = actions[action];
  return (
    <form
      className="desk-stack"
      onSubmit={(e) => {
        e.preventDefault();
        const fields = new FormData(e.currentTarget);
        void op.send(
          endpoint,
          {
            expected_version: report.version,
            preview_digest: report.digest,
            action,
            mesh_hash: source?.mesh_hash,
            usage_id: selected || null,
            reason: fields.get("reason"),
            acknowledge_difference: fields.has("difference"),
          },
          refresh,
        );
      }}
    >
      {source &&
        (source.choices.length ? (
          <fieldset className="desk-options">
            <legend>Which use belongs to this source?</legend>
            {source.choices.map((candidate) => (
              <label className="desk-check" key={candidate.usage_id}>
                <input
                  type="radio"
                  required
                  name="candidate"
                  disabled={!candidate.active}
                  value={candidate.usage_id}
                  checked={selected === candidate.usage_id}
                  onChange={() => choose(candidate.usage_id)}
                />
                <Reference value={candidate} />
              </label>
            ))}
          </fieldset>
        ) : (
          <p>No controlled use is mapped. This review keeps the file unresolved and assigns no demand.</p>
        ))}
      {different ? (
        <label className="desk-check" key={selected}>
          <input type="checkbox" required name="difference" />I checked the changed quantity or spend and explained
          the difference below.
        </label>
      ) : null}
      {picked && ((source?.units && !compared) || (source?.usd && !compared?.usd) || compared?.reason) ? (
        <p className="desk-warning">
          This choice blocks activation until missing or conflicting demand is resolved.
        </p>
      ) : null}
      <Field label="Review reason" hint={help}>
        <textarea name="reason" required maxLength={2000} rows={2} />
      </Field>
      {action !== "review" && (
        <label className="desk-check">
          <input type="checkbox" required />I reviewed this change for the active organization.
        </label>
      )}
      <Problem error={op.error} retry={refresh} />
      <div className="desk-actions">
        <Save label={title} busy={op.busy} />
      </div>
    </form>
  );
}

function Review({ report, refresh }: { report: Report; refresh: () => void }) {
  const [filter, setFilter] = useState("");
  const same = report.legacy.digest === report.journal.digest;
  const allowed: Action[] =
    report.mode === "individual"
      ? ["capture"]
      : report.mode === "frozen"
        ? report.rollback_safe
          ? ["rollback", "replay"]
          : ["replay"]
        : report.mode === "enabled"
          ? ["freeze"]
          : !same
            ? ["capture", "freeze"]
            : report.pending || report.blocked
              ? ["freeze"]
              : ["enable", "freeze"];
  const filtered = report.rows.filter((row) =>
    [row.mesh_hash, ...row.filenames, ...Object.values(row.legacy_ids).flat()].some((field) =>
      field.toLowerCase().includes(filter.trim().toLowerCase()),
    ),
  );
  return (
    <>
      <section className="desk-panel">
        <div className="desk-spread">
          <h2>{modes[report.mode]}</h2>
          <button className="btn sm" onClick={refresh}>
            Refresh preview
          </button>
        </div>
        <p>Review each file against its original source. A filename alone cannot identify a revision.</p>
        <div className="desk-grid">
          {(
            [
              ["Original records", report.legacy],
              ["Journal copy", report.journal],
            ] as const
          ).map(([name, line]) => (
            <div key={name}>
              <h3>{name}</h3>
              <p>
                {count(line.hashes, "file")} · {count(line.source_counts.context, "context")} ·{" "}
                {count(line.source_counts.analysis, "analysis", "analyses")} ·{" "}
                {count(line.source_counts.decision, "decision")}
                {!!line.source_counts.signature && " · " + count(line.source_counts.signature, "shape signature")}
                {!!line.source_counts.actual && " · " + count(line.source_counts.actual, "matched actual")}
              </p>
              <p>
                {units(line.declared_flat_units, "declared")} · {money(line.priced_contexts ? line.declared_flat_usd : null)} across{" "}
                {count(line.priced_contexts, "priced context")}
              </p>
              <details>
                <summary>Source fingerprint</summary>
                <code>{line.digest}</code>
              </details>
            </div>
          ))}
        </div>
        <p className="desk-note" role="status">
          {report.pending} pending · {report.blocked} blocked · {report.mapped.hashes} mapped ·{" "}
          {report.unresolved.hashes} unresolved
        </p>
        <p>
          Mapped demand covers {units(report.mapped.units)} with {money(report.mapped.usd)} in known spend.
          Unresolved sources retain {units(report.unresolved.units, "original")} and {money(report.unresolved.usd)} in
          known spend. Totals exclude unknown prices.
        </p>
        {!report.journal_valid ? (
          <p className="desk-warning" role="alert">
            The journal could not be verified. Stop and reconcile the recorded changes.
          </p>
        ) : (
          <>
            {report.mode === "frozen" && !report.rollback_safe && (
              <p className="desk-warning">
                The source or decision history changed. Restore is blocked. Replay preserves the new work.
              </p>
            )}
            {!same && report.mode === "shadow" && (
              <p className="desk-warning">
                Original records changed. Capture the current records before reviewing.
              </p>
            )}
            {allowed.map((action) => (
              <details className="desk-fold" key={action}>
                <summary>{actions[action][0]}</summary>
                <Change action={action} report={report} refresh={refresh} />
              </details>
            ))}
          </>
        )}
      </section>
      <section className="desk-panel">
        <div className="desk-spread">
          <h2>Source review</h2>
          <Field label="Find a file or original ID">
            <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </Field>
        </div>
        {!filtered.length && (
          <p>{report.rows.length ? "No matching source." : "No legacy sources in this organization."}</p>
        )}
        <ul className="desk-list">
          {filtered.map((row) => (
            <li key={row.mesh_hash}>
              <details>
                <summary>
                  <b dir="auto">{row.filenames[0] ?? row.mesh_hash.slice(0, 14)}</b> ·{" "}
                  {row.reviewed ? (row.usage_id ? "Mapped" : "Unresolved") : "Needs review"}
                </summary>
                <code>{row.mesh_hash}</code>
                <p>
                  <bdi dir="ltr">{units(row.units, "original")} · {annualAmount(row.usd)}</bdi>
                </p>
                {Object.entries(row.legacy_ids).map(
                  ([kind, ids]) =>
                    ids.length > 0 && (
                      <p key={kind}>
                        Original {kind} IDs <code>{ids.join(", ")}</code>
                      </p>
                    ),
                )}
                <div className="desk-actions">
                  <Link className="btn sm" href={R.uses(row.mesh_hash)}>
                    View uses
                  </Link>
                </div>
                {row.reviewed && (
                  <p className="desk-note" dir="auto">
                    {row.reason}
                  </p>
                )}
                {report.mode === "shadow" && same && report.journal_valid ? (
                  <Change action="review" source={row} report={report} refresh={refresh} />
                ) : (
                  row.choices.map((c) => <Reference key={c.usage_id} value={c} />)
                )}
              </details>
            </li>
          ))}
        </ul>
      </section>
      {report.events.length > 0 && (
        <details className="desk-panel">
          <summary>Migration history · {count(report.events.length, "event")}</summary>
          <ol className="desk-list">
            {report.events.map((e) => (
              <li key={e.sequence}>
                <b>
                  {e.sequence} · {e.action} · Member {e.actor}
                </b>
                <p dir="auto">{e.reason}</p>
              </li>
            ))}
          </ol>
        </details>
      )}
    </>
  );
}

function Demand({ revision }: { revision: number }) {
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const path = /^(19|[2-9]\d)\d{2}$/.test(year) ? "/usages/portfolio?year=" + year : null;
  const { data, loading, error, retry } = useRead<Portfolio>(path, revision);
  return (
    <section className="desk-panel">
      <div className="desk-spread">
        <h2>Annual demand</h2>
        <Field label="Demand year">
          <input type="number" min={1900} max={9999} value={year} onChange={(e) => setYear(e.target.value)} />
        </Field>
      </div>
      <p>
        Each use you can see counts once. We round each annual cost to cents before adding it to the total.
        Held uses and missing prices add no spend. Repairs and replacements stay separate.
      </p>
      {!path && <p>Enter a four-digit year from 1900.</p>}
      {loading && <Waiting />}
      <Problem error={error} retry={retry} />
      {data && path && (
        <>
          <dl className="desk-facts">
            {Object.entries(data.totals).map(([stream, total]) => (
              <div key={stream}>
                <dt>{stream === "build" ? "Original builds" : stream === "repair" ? "Repair" : "Replacement"}</dt>
                <dd dir="ltr">{annualTotal(total)}</dd>
                {String(total.priced_units) === String(total.units) && <small dir="ltr">{units(total.priced_units, "priced")}</small>}
              </div>
            ))}
          </dl>
          <div className="desk-spread">
            <p>{data.held} held outside totals</p>
            <DownloadFile path={path + "&download=true"} label="Download demand JSON" />
          </div>
          {!data.rows.length && <p>No declared uses for this year.</p>}
          <ul className="desk-list">
            {data.rows.map((row) => (
              <li key={row.usage_id}>
                <div className="desk-spread">
                  <div>
                    <Link href={R.queue + "?usage=" + row.usage_id} className="desk-back" dir="auto">
                      {row.part_number} · Rev {row.revision} · {row.site}
                    </Link>
                    <span className="desk-sub" dir="auto">
                      {row.occurrence} · v{row.version} · {row.basis ?? "No basis"}
                    </span>
                  </div>
                  <div dir="ltr">
                    {row.reason ? (
                      <b>Held for {row.reason.replaceAll("_", " ")}</b>
                    ) : (
                      <>
                        <b>{units(row.units)} · {annualAmount(row.usd)}</b>
                        {row.usd !== null && <span className="desk-sub">{annualPrice(row)}</span>}
                      </>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export function Transition() {
  const { organization } = useShell();
  const { user } = useAuth();
  const admin = organization?.org_role === "admin" && user && user.role !== "viewer" && user.role !== "superadmin";
  const [revision, advance] = useState(0);
  const { data, loading, error, retry } = useRead<Report>(admin ? endpoint : null, revision);
  return (
    <div className="desk-stack">
      <Back />
      <ScreenTitle
        title="Demand and migration"
        subtitle="Check declared annual volume and purchase prices before switching an organization to controlled uses."
      />
      <Demand revision={revision} />
      {admin ? (
        <>
          {loading && <Waiting label="Checking migration history…" />}
          <Problem error={error} retry={retry} />
          {data && <Review key={data.digest} report={data} refresh={() => advance((n) => n + 1)} />}
        </>
      ) : (
        <Empty title="Source review is for customer administrators">
          <p>Each administrator also needs access to every controlled use.</p>
        </Empty>
      )}
    </div>
  );
}
