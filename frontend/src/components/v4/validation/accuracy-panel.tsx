"use client";

/**
 * "Checked against your real numbers": ScaleCAD's estimate against your actual
 * machine hours and cost per part, per part and overall, per method. Works on
 * every plan. Honest about how many parts it rests on. Used on Actual costs
 * (every part, every actual) and on a catalog run's board (that run's parts).
 */
import * as React from "react";
import Link from "next/link";
import { R } from "../routes";
import { Fig, Loading, Panel, cx } from "../ui";
import { getAccuracy, type Accuracy, type Comparison, type Metric, type Stats } from "./api";
import { reportHref } from "./routes";
import { absPct, boughtLine, contextLine, hourLineWord, leanWord, methodWord, metricValue, partsWord, pctWord, rangeWord, ratesWord, statsLine, summaryLine } from "./words";
import "./validation.css";

export function useAccuracy(scope: { part?: string | null; run?: string | null }, tick = 0) {
  const [data, setData] = React.useState<Accuracy | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [n, setN] = React.useState(0);
  const key = `${scope.part ?? ""}|${scope.run ?? ""}`;
  React.useEffect(() => {
    let live = true;
    setError(null);
    getAccuracy({ part: scope.part, run: scope.run }).then(
      (d) => live && setData(d),
      (e) => live && setError(e instanceof Error ? e.message : "The comparison didn’t load.")
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick, n]);
  return { data, error, reload: () => setN((x) => x + 1) };
}

function MetricCell({ kind, m }: { kind: "hours" | "cost"; m: Metric | null }) {
  if (!m) return <span className="muted">—</span>;
  const range = rangeWord(kind, m);
  // The printed numbers and the arithmetic on exactly them, so a calculator agrees (ce-12).
  const sh = m.shown;
  return (
    <>
      <b className="num">{sh?.actual ?? metricValue(kind, m.actual)}</b> <span className="num">vs {sh?.estimate ?? metricValue(kind, m.estimate)}</span>{" "}
      <span className="val-err">{sh?.error ?? pctWord(m.error_pct)}</span>
      {sh?.formula ? <small className="num">{sh.formula}</small> : null}
      {kind === "cost" && m.basis === "model" && m.basis_note ? <small>{m.basis_note}</small> : null}
      <small>{range ?? "No stated range"}</small>
    </>
  );
}

function rangeChip(c: Comparison) {
  const ins = [c.hours?.inside, c.cost?.inside].filter((x) => x != null) as boolean[];
  if (!ins.length) return null;
  const all = ins.every(Boolean);
  const none = ins.every((x) => !x);
  return (
    <span className={cx("chip", all ? "c-ok" : none ? "c-bad" : "c-warn")}>
      <i aria-hidden="true" />
      {all ? "In range" : none ? "Outside range" : "Partly in range"}
    </span>
  );
}

function figsOf(d: Accuracy) {
  const s = d.summary;
  const cov = (st: Stats) => (st.with_range ? `${st.inside} of ${st.with_range}` : "—");
  const inside = s.hours.with_range + s.cost.with_range;
  return (
    <div className="val-figs">
      <Fig k="Parts with actuals" v={String(s.parts)} sub={s.enough ? (s.record_basis === "run" ? "this run’s estimates" : "latest estimates") : `${s.min_parts} needed for comparison`} tone={s.enough ? undefined : "warn"} />
      <Fig k="Machine hours" v={s.hours.n ? absPct(s.hours.median_abs_pct) : "—"} sub={s.hours.n ? `median error · worst ${pctWord(s.hours.worst_pct)}` : "no hours given"} />
      <Fig k="Cost per part" v={s.cost.n ? absPct(s.cost.median_abs_pct) : "—"} sub={s.cost.n ? `median error · worst ${pctWord(s.cost.worst_pct)}` : "no costs given"} />
      <Fig k="Inside ScaleCAD’s range" v={inside ? `${s.hours.inside + s.cost.inside} of ${inside}` : "—"} sub={inside ? `hours ${cov(s.hours)} · cost ${cov(s.cost)}` : "no ranges to check"} />
    </div>
  );
}

export function MethodTable({ d }: { d: Accuracy }) {
  const per = d.summary.per_process;
  if (!per.length) return null;
  return (
    <div className="val-wrap">
      <table className="val-t stack">
        <thead>
          <tr>
            <th scope="col">Method</th>
            <th scope="col">Machine hours</th>
            <th scope="col">Cost per part</th>
          </tr>
        </thead>
        <tbody>
          {per.map((p) => (
            <tr key={p.process}>
              <td>
                <b>{methodWord(p.process)}</b>
                <small>{!p.hours.enough && !p.cost.enough ? `Fewer than ${d.summary.min_per_method} actuals: says little yet` : leanWord(p.hours.n >= p.cost.n ? p.hours : p.cost) ?? "No lean either way"}</small>
              </td>
              <td data-k="Machine hours">
                {statsLine(p.hours)}
                {p.hours.n && !p.hours.enough ? <small>{`${p.hours.n} of ${d.summary.min_per_method} actuals`}</small> : null}
              </td>
              <td data-k="Cost per part">
                {statsLine(p.cost)}
                {p.cost.n && !p.cost.enough ? <small>{`${p.cost.n} of ${d.summary.min_per_method} actuals`}</small> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ActualsTable({ rows, limit = 40 }: { rows: Comparison[]; limit?: number }) {
  const [all, setAll] = React.useState(false);
  // Real actuals first, test rows after them; newest first within each.
  const ordered = React.useMemo(() => [...rows].sort((a, b) => Number(a.test) - Number(b.test)), [rows]);
  const shown = all ? ordered : ordered.slice(0, limit);
  if (!rows.length) return null;
  return (
    <>
      <div className="val-wrap">
        <table className="val-t stack">
          <thead>
            <tr>
              <th scope="col">Part</th>
              <th scope="col">Hours: yours vs ScaleCAD</th>
              <th scope="col">Cost each: yours vs ScaleCAD</th>
              <th scope="col">
                <span className="sr">Range</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((c) => (
              <tr key={c.id}>
                <td>
                  {c.part_key ? <Link dir="auto" href={R.part(c.part_key)}>{c.file_name ?? "Part"}</Link> : <b dir="auto">{c.file_name}</b>}
                  {c.part_number ? <span className="muted"> · <bdi>{c.part_number}</bdi></span> : null}
                  <small dir="auto">{contextLine(c)}</small>
                  {c.kind === "bought" ? <small dir="auto"><b style={{ fontWeight: 600 }}>{c.source_type === "quote" ? "Supplier quote" : c.source_type === "invoice" ? "Supplier invoice" : "Supplier record"}</b>{c.compared_with && ` · compared with ${c.compared_with}`}</small> : c.compared_with ? <small dir="auto">Made by you · compared with {c.compared_with}</small> : null}
                  {c.rates && !c.rates_excluded ? <small dir="auto">{c.rates.text}</small> : null}
                  {c.note ? <small dir="auto">{c.note}</small> : null}
                </td>
                <td data-k="Machine hours each" dir="ltr">
                  <MetricCell kind="hours" m={c.hours} />
                  {(c.hour_lines ?? []).map((l) => (
                    <small key={l.line} className="num">
                      {hourLineWord(l)}
                    </small>
                  ))}
                </td>
                <td data-k="Cost each" dir="ltr">
                  <MetricCell kind="cost" m={c.cost} />
                </td>
                <td>
                  {c.test ? (
                    <span className="chip c-unk">
                      <i aria-hidden="true" />
                      Excluded
                    </span>
                  ) : (
                    rangeChip(c)
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > limit ? (
        <p className="val-more">
          {all ? `All ${rows.length}.` : `Newest ${limit} of ${rows.length}.`}
          <button className="btn sm ghost" type="button" onClick={() => setAll((a) => !a)}>
            {all ? "Show fewer" : "Show all"}
          </button>
        </p>
      ) : null}
    </>
  );
}

/**
 * The panel. `run` narrows it to one catalog run's parts (compact: no per-actual
 * table, links to Actual costs and the report). `onImport` offers the import when
 * there are no actuals yet.
 */
export function AccuracyPanel({
  run,
  compact,
  tick,
  onImport,
}: {
  run?: string | null;
  compact?: boolean;
  tick?: number;
  onImport?: () => void;
}) {
  const { data, error, reload } = useAccuracy({ run }, tick);
  const s = data?.summary ?? null;
  const lead = summaryLine(s);
  return (
    <Panel
      id="accuracy"
      title="Checked against your real numbers"
      note={s && (s.parts || s.test) ? <span className="val-note">{s.parts ? `${partsWord(s.parts)}${s.test ? ` · ${s.test} excluded` : ""}` : `${s.test} excluded`}</span> : undefined}
      actions={
        <span className="val-noprint" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {compact ? (
            <Link className="btn sm" href={R.actuals}>
              Actual costs
            </Link>
          ) : null}
          <Link className="btn sm" href={reportHref(run ?? null)}>
            Pilot report
          </Link>
        </span>
      }
    >
      {error ? (
        <p className="val-lead warn" role="alert" style={{ paddingBottom: 12 }}>
          The comparison didn’t load: {error}{" "}
          <button className="btn sm" type="button" onClick={reload}>
            Retry
          </button>
        </p>
      ) : !data || !s ? (
        <Loading rows={2} label="Comparing with your actuals" />
      ) : (
        <>
          <p className={cx("val-lead", s.parts > 0 && !s.enough && "warn")} aria-live="polite">
            {s.parts > 0 && s.population ? <b style={{ fontWeight: 600 }}>What you made: </b> : null}
            {lead}
          </p>
          {boughtLine(s) ? (
            <p className="val-lead" aria-live="polite">
              <b style={{ fontWeight: 600 }}>Supplier comparisons · </b>
              {boughtLine(s)}
            </p>
          ) : null}
          {!compact && (
            <p className="val-sub">
              Keep test jobs marked as synthetic. Supplier quotes and invoices are separate comparisons.{" "}
              <Link href="/method#evidence">Which costs count as evidence?</Link>
            </p>
          )}
          {s.parts > 0 ? figsOf(data) : null}
          {s.parts > 0 ? <MethodTable d={data} /> : null}
          {!compact && data.rows.length ? <ActualsTable rows={data.rows} /> : null}
          {s.parts === 0 && !s.bought?.actuals && !s.quoted?.actuals && !compact && onImport ? (
            <p className="val-more">
              <button className="btn sm ink" type="button" onClick={onImport}>
                Import actuals
              </button>
              <span>A CSV or Excel export with a part number or file name, quantity, and machine hours or cost per part.</span>
            </p>
          ) : null}
          <p className="val-sub" dir="auto">
            {compact && s.parts === 0
              ? "Import your shop’s actual hours or costs in Your shop › Actual costs; parts of this run are compared here."
              : `Error is ScaleCAD’s estimate against your actual: +10% means ScaleCAD said 10% more. Compared with the estimate for the same part, method and quantity${data.calibration ? ", from before your calibration" : ""}.`}
            {s.not_compared ? ` ${s.not_compared} ${s.not_compared === 1 ? "actual isn’t" : "actuals aren’t"} comparable (method not priced, or a quantity the record can’t price).` : ""}
            {!compact && data.rows.some((r) => r.cost?.basis === "model") ? " A quantity the record didn’t price is compared with the record’s own model at that quantity: what the order pays once, over the quantity, plus what each part adds." : ""}
          </p>
          {ratesWord(s) ? <p className={cx("val-sub", (s.rates_excluded ?? 0) > 0 && "warn")}>{ratesWord(s)}</p> : null}
        </>
      )}
    </Panel>
  );
}
