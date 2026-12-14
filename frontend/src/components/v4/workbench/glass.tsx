"use client";

/**
 * F3 · Line by line: one method at one costed quantity, every cost driver with
 * its source and tag, the lines that sum to the unit cost, the confidence
 * band, the assumptions, and overrides that re-cost for real (POST
 * /validate/cost with the override; the engine tags touched lines Yours).
 * The Details sheet traces the same estimate: how it adds up, how sure it is, sources and
 * the session's overrides.
 */
import * as React from "react";
import { useSearchParams } from "next/navigation";
import type { CostDriver, CostEstimate, CostOptions } from "@/lib/api";
import { canOverrideDriver, costOverrideError, driverOverrideKey, driverRateLabel, driverRateUnit, parseDriverRate } from "@/lib/cost-views";
import { deriveBreakeven } from "@/lib/breakeven";
import { Empty, cx } from "../ui";
import { sourceSummary } from "../part/model";
import {
  EDITABLE_ASSUMPTIONS,
  assumptionDraft,
  assumptionEdit,
  assumptionKey,
  bandPct,
  costedQtys,
  decisionAt,
  driverValue,
  breakdownChoice,
  breakdownQuantity,
  governance,
  lineRows,
  methodsAt,
  nearestQty,
  provOf,
  scenarioLabel,
  sumCheck,
} from "./derive";
import { addScenario, getWb, recost, useWb } from "./session";
import { wbRecord } from "./cost-url";
import { WbHead, useNeedFile, useToast, useWbNav, wbHref } from "./chrome";
import { baseMeta, useShopName } from "./decision";
import { assumptionName, assumptionValue, driverName, money, qtyListText, qtyText, signedMoney } from "./words";
import { lineDriver } from "@/lib/cost-lines";
import type { TabProps } from "./workbench";

type Edit = { row: string; key: string; vname: string; label: string; unit: string; draft: string; err: string };

// The Details sheet's open state and tab are remembered for this tab's session.
const inspMem: { open: boolean; tab: "lin" | "gov" | "src" | "aud" } = { open: true, tab: "src" };
function remember(patch: Partial<typeof inspMem>) {
  Object.assign(inspMem, patch);
}

function Pencil() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M10.5 2.5 13.5 5.5 6 13H3v-3l7.5-7.5Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

function Editor({ edit, setEdit, apply }: { edit: Edit; setEdit: (e: Edit | null) => void; apply: () => void }) {
  return (
    <>
      <div className="ed">
        <label className="field">
          {edit.label}, {edit.unit}
          <input
            type="text"
            inputMode="decimal"
            value={edit.draft}
            aria-invalid={!!edit.err}
            autoFocus
            onChange={(e) => setEdit({ ...edit, draft: e.target.value, err: "" })}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                apply();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setEdit(null);
              }
            }}
          />
        </label>
        <button className="ib ok" type="button" aria-label="Apply override" onClick={apply}>
          ✓
        </button>
        <button className="ib" type="button" aria-label="Cancel override" onClick={() => setEdit(null)}>
          ✕
        </button>
      </div>
      {edit.err ? (
        <p className="err" role="alert">
          {edit.err}
        </p>
      ) : null}
    </>
  );
}

function bandTitle(conf: CostEstimate["confidence"] | null, band: number | null): string {
  if (conf?.method === "measured-residual") return conf.validated ? "Range from past jobs" : "Range from synthetic data";
  return band != null ? `Assumed range ±${band}%` : "Range";
}

function bandSub(conf: CostEstimate["confidence"] | null): string {
  if (!conf) return "No measured range for this estimate";
  if (conf.method === "measured-residual") {
    return conf.validated ? `Based on ${conf.n_samples} real job${conf.n_samples === 1 ? "" : "s"}` : "This range uses synthetic records.";
  }
  return /root-sum-square/.test(conf.basis ?? "")
    ? "Calculated from the assumed range on each cost line."
    : "Uses the stated range for this process family.";
}

export function GlassTab({ part, qty, setQty }: TabProps) {
  const s = useWb();
  const sp = useSearchParams();
  const nav = useWbNav();
  const toast = useToast();
  const { need } = useNeedFile();
  const shopName = useShopName();
  const report = s.report;
  const qs = React.useMemo(() => (report ? costedQtys(report) : []), [report]);
  const be = React.useMemo(() => (report ? deriveBreakeven(report) : null), [report]);
  const qParam = sp.get("q");
  const procParam = sp.get("proc");
  const grade = sp.get("material");
  const fallbackQty = nearestQty(qs, qty ?? qs[0] ?? 1);
  const q = breakdownQuantity(qs, qParam, qty);
  const methods = React.useMemo(() => (report && q != null ? methodsAt(report, q) : []), [report, q]);
  const suggested = report && be && q != null && procParam === null && grade === null
    ? decisionAt(report, be, q)?.curve : null;
  const chosen = suggested && methods.some(m => m.process === suggested.process && m.material === suggested.material)
    ? breakdownChoice(methods, suggested.process, suggested.material)
    : breakdownChoice(methods, procParam, grade);
  const proc = chosen?.process ?? null;
  const exact = chosen?.estimate ?? null;
  const baseEst = s.baseline && proc && exact && q != null
    ? breakdownChoice(methodsAt(s.baseline, q), proc, exact.material)?.estimate
    : null;
  const ov = React.useMemo(() => s.opts.overrides ?? {}, [s.opts.overrides]);
  const ovKeys = Object.keys(ov);
  const recosting = s.cost.phase === "running";

  const [open, setOpen] = React.useState<string | null | undefined>(undefined);
  const [edit, setEdit] = React.useState<Edit | null>(null);
  const [insp, setInspState] = React.useState(inspMem.open);
  const setInsp = (v: boolean) => {
    remember({ open: v });
    setInspState(v);
  };
  const [itab, setItabState] = React.useState(inspMem.tab);
  const setItab = (t: typeof itab) => {
    remember({ tab: t });
    setItabState(t);
  };
  const railRef = React.useRef<HTMLButtonElement>(null);
  const collapseRef = React.useRef<HTMLButtonElement>(null);

  const pick = (process: string | null, material: string | null, quantity: number) => {
    setEdit(null);
    nav(wbHref("glass", part, { ...wbRecord(getWb()), proc: process, material, q: quantity }), true);
    setQty(quantity);
  };
  // The quantity read here is the breakdown's quantity: Summary opens at it, never at 10,000 by itself (ce-19).
  React.useEffect(() => {
    if (q != null && q !== qty) setQty(q);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const runWith = (next: CostOptions, done: string) => {
    need("re-cost with this change", async () => {
      const r = await recost(next);
      toast(r ? done : "Re-cost didn’t finish. The last good numbers stay.");
    });
  };

  const apply = () => {
    const e = edit;
    if (!e) return;
    // Percent assumptions (overhead, margin, utilization) are typed as percents: 15 is 15% (ce-17).
    const parsed = assumptionEdit(e.vname, e.draft);
    const err = "err" in parsed ? parsed.err : costOverrideError(e.vname, String(parsed.value));
    if (err || "err" in parsed) {
      setEdit({ ...e, err: err ?? "Enter a number." });
      return;
    }
    const n = parsed.value;
    setEdit(null);
    if (e.key === "cavities") runWith({ ...s.opts, cavities: Math.round(n) }, `Mold cavities set to ${Math.round(n)}. Re-costed.`);
    else runWith({ ...s.opts, overrides: { ...ov, [e.key]: n } }, `${e.label} ${parsed.shown}${parsed.shown.endsWith("%") ? "" : ` ${e.unit}`}. Re-costed, tagged Yours.`);
  };

  const laborNow = ov.labor_rate ?? report?.assumptions.find((a) => a.name === "labor_rate")?.value ?? null;
  const startDriverEdit = (d: CostDriver) => {
    if (!report || !proc) return;
    const key = driverOverrideKey(d.name, proc, report.material_class);
    if (!key) return;
    const curV = ov[key] ?? (d.name === "labor_cost" || d.name === "setup_cost" ? laborNow : parseDriverRate(d));
    const unit = driverRateUnit(d.name) === "$/hr" ? "$/h" : driverRateUnit(d.name);
    const label = driverRateLabel(d.name);
    setOpen(d.name);
    setEdit({ row: `drv:${d.name}`, key, vname: key, label: label[0].toUpperCase() + label.slice(1), unit, draft: curV == null ? "" : String(curV), err: "" });
  };

  // The hand work and handling allowance on the Labor line (post_hr_part.<PROCESS>, 0.5 h by default):
  // a what-if that re-costs with your hours a part (ce-18).
  const handKey = proc ? `post_hr_part.${proc.toUpperCase()}` : null;
  const startHandEdit = (d: CostDriver) => {
    if (!handKey) return;
    const m = /(?:post-process|finish)\s+([0-9]+(?:\.[0-9]+)?)\s?hr/.exec(d.source ?? "");
    const cur = ov[handKey] ?? (m ? Number(m[1]) : null);
    setOpen(d.name);
    setEdit({ row: `drv:${d.name}`, key: handKey, vname: handKey, label: "Hand work and handling allowance", unit: "hours a part", draft: cur == null ? "" : String(cur), err: "" });
  };

  const meta = [...baseMeta(s), report ? `Quantities ${qtyListText(report.quantities)}` : ""];
  const head = <WbHead tab="glass" part={part} meta={meta} wide={!insp} />;

  if (!report || !chosen || !exact || !proc || q == null) {
    return (
      <>
        {head}
        <div className="wb-main full">
          <div className="panel">
            <Empty
              title={report && qs.length ? "This price is unavailable" : "No cost breakdown yet"}
              actions={
                !report ? (
                  <button className="btn ink sm" type="button" onClick={() => need("cost it", () => void recost(s.opts))}>
                    Cost this part
                  </button>
                ) : fallbackQty != null ? (
                  <button className="btn ink sm" type="button" onClick={() => pick(null, null, q ?? fallbackQty)}>
                    Show available prices at {qtyText(q ?? fallbackQty)}
                  </button>
                ) : undefined
              }
            >
              {!report ? "The lines open once the part is costed." : qs.length
                ? q == null
                  ? "This order size has no finished price. Choose an available size to see its breakdown."
                  : "We couldn’t match a single finished price to this process, material and quantity. Choose another price to see its breakdown."
                : "This part has no finished prices to break down."}
            </Empty>
          </div>
        </div>
      </>
    );
  }

  const drivers = exact.drivers ?? [];
  const openRow = open === undefined ? drivers.find((d) => canOverrideDriver(d.name))?.name ?? null : open;
  const lines = lineRows(exact);
  const sum = sumCheck(exact);
  const conf = exact.confidence ?? null;
  const band = bandPct(exact);
  const lo = conf?.low_usd ?? (band != null ? exact.unit_cost_usd * (1 - band / 100) : null);
  const hi = conf?.high_usd ?? (band != null ? exact.unit_cost_usd * (1 + band / 100) : null);
  const delta = baseEst && ovKeys.length ? exact.unit_cost_usd - baseEst.unit_cost_usd : null;
  const gov = governance(drivers);
  const procLabel = chosen.name;
  const unit = money(exact.unit_cost_usd);
  const qLabel = qtyText(q);
  const geo = report.geometry;
  const filename = s.filename ?? report.filename;

  return (
    <>
      {head}
      <div className={cx("wb-main", !insp && "wide", recosting && "busy")}>
        <section className="panel pick" aria-label="Pick a process and quantity">
          <div className="prow">
            <span className="plab" id="gb-p">
              Process
            </span>
            <div className="pks" role="group" aria-label="Process">
              {methods.map((m) => (
                <button
                  key={JSON.stringify([m.process, m.material])}
                  type="button"
                  className={cx("pk", m === chosen && "on", !m.ready && "nr")}
                  aria-pressed={m === chosen}
                  title={m.ready ? m.material : `${m.material} · needs a design change first`}
                  onClick={() => pick(m.process, m.material, q)}
                >
                  {m.name}{methods.some(row => row !== m && row.process === m.process) ? ` · ${m.material}` : ""} <small className="vchg">{money(m.unit)}</small>
                </button>
              ))}
            </div>
          </div>
          <div className="prow">
            <span className="plab">Quantity</span>
            <span className="seg" role="group" aria-label="Quantity">
              {qs.map((x) => (
                <button key={x} type="button" className={cx(x === q && "on", "num")} aria-pressed={x === q} onClick={() => pick(proc, exact.material, x)}>
                  {qtyText(x)}
                </button>
              ))}
            </span>
          </div>
        </section>
        <section className="panel" aria-labelledby="gb-h">
          <div className="ph">
            <h2 id="gb-h">
              {procLabel} at {qLabel}
            </h2>
            <span>
              {exact.material}
              {chosen.ready ? "" : " · if redesigned"}
            </span>
          </div>
          <div className="big5" aria-live="polite">
            <b className="num vchg">{unit}</b>
            <span>each</span>
            {lo != null && hi != null ? (
              <span className="num">
                {money(lo)} to {money(hi)}
                {conf?.method === "measured-residual" ? (conf.validated ? " · past jobs" : " · synthetic data") : " · assumed range"}
              </span>
            ) : null}
            <span className={cx("src", delta != null && Math.abs(delta) >= 0.005 ? "s-yours" : "s-typ")}>
              {delta == null ? (ovKeys.length ? "No matching baseline" : "ScaleCAD’s estimate") : Math.abs(delta) < 0.005 ? "Same as without overrides" : `${delta > 0 ? "+" : "−"}${money(Math.abs(delta))} vs without overrides`}
            </span>
          </div>
          <div className="gh">
            <span>Cost drivers</span>
            <span>Open one to see its source and edit its rate</span>
          </div>
          <div className="drv">
            {drivers.map((d) => {
              const p = provOf(d.provenance, d.rate_card);
              const isOpen = openRow === d.name;
              const row = `drv:${d.name}`;
              const can = canOverrideDriver(d.name);
              const editing = edit?.row === row;
              return (
                <div key={d.name} className={cx("dr", isOpen && "open", p.kind === "typ" && "typ")}>
                  <button
                    type="button"
                    className="drh"
                    aria-expanded={isOpen}
                    onClick={() => {
                      setOpen(isOpen ? null : d.name);
                      if (editing) setEdit(null);
                    }}
                  >
                    <span className="nm">{driverName(d.name)}</span>
                    <span className={cx("src", p.cls)}>{p.label}</span>
                    <span className="bd num">{d.error_band_pct != null ? `±${d.error_band_pct}%` : ""}</span>
                    <b className="num vchg">{driverValue(d)}</b>
                    <span className="car" aria-hidden="true">
                      ▾
                    </span>
                  </button>
                  {isOpen ? (
                    <div className="drb">
                      <p className="srcx">{d.source}</p>
                      {can && !editing ? (
                        <div className="erow">
                          <button className="btn sm" type="button" onClick={() => startDriverEdit(d)}>
                            Override {driverRateLabel(d.name)}
                          </button>
                          {d.name === "labor_cost" && handKey ? (
                            <button className="btn sm" type="button" onClick={() => startHandEdit(d)}>
                              Hand work hours a part
                            </button>
                          ) : null}
                          <span className="hintx">Tags it Yours and re-costs</span>
                        </div>
                      ) : null}
                      {editing && edit ? <Editor edit={edit} setEdit={setEdit} apply={apply} /> : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
        <div className="two">
          <div>
            <section className="panel" aria-labelledby="gb-sum">
              <div className="ph">
                <h2 id="gb-sum">Sum check</h2>
                <span>Lines add up to the unit cost</span>
              </div>
              <div className="sig">
                {lines.map((l) => (
                  <React.Fragment key={l.key}>
                    <span style={l.rounding ? { color: "var(--ink3)" } : undefined}>{l.label}</span>
                    <b className="num vchg">{l.rounding ? signedMoney(l.v) : money(l.v)}</b>
                  </React.Fragment>
                ))}
                <span className="t">Sum of the lines</span>
                <b className={cx("t num", sum.coherent ? "okt" : "bdt")}>
                  {money(sum.sum)}
                  {sum.coherent ? " = unit cost ✓" : ` ≠ ${unit}`}
                </b>
              </div>
              {sum.note ? <p style={{ margin: "0 16px 14px", color: "var(--ink3)", fontSize: 12.5 }}>{sum.note}</p> : null}
            </section>
            <section className="panel" aria-labelledby="gb-conf">
              <div className="ph">
                <h2 id="gb-conf">{bandTitle(conf, band)}</h2>
                <span>{bandSub(conf)}</span>
              </div>
              {lo != null && hi != null ? (
                <>
                  <div className="bandl num gbandl">
                    <span>{money(lo)}</span>
                    <span>{unit}</span>
                    <span>{money(hi)}</span>
                  </div>
                  <div className={cx("band gband", conf?.validated && "val")} role="img" aria-label={`Range ${money(lo)} to ${money(hi)}, point ${unit}`}>
                    <i />
                  </div>
                </>
              ) : null}
              <p style={{ margin: "6px 16px 14px", color: "var(--ink3)", fontSize: 12.5 }}>
                {conf?.basis ?? (band != null ? `±${band}% stated error band on the point estimate.` : "No band stated.")}
              </p>
            </section>
          </div>
          <section className="panel" aria-labelledby="gb-asm">
            <div className="ph">
              <h2 id="gb-asm">Assumptions</h2>
              <span>Pencil ones re-cost</span>
            </div>
            <div className="asm">
              {report.assumptions.map((a) => {
                const key = assumptionKey(a.name);
                const row = `asm:${a.name}`;
                const can = !!EDITABLE_ASSUMPTIONS[a.name];
                const isOv = key === "cavities" ? false : ov[key] != null;
                const p = provOf(isOv ? "USER" : a.provenance, isOv ? null : a.rate_card);
                const editing = edit?.row === row;
                return (
                  <div className="ar" key={a.name}>
                    <span title={a.source}>{assumptionName(a.name)}</span>
                    <b className="num">{assumptionValue(a.name, isOv ? ov[key] : a.value, a.unit)}</b>
                    <span className={cx("src", p.cls)}>{p.label}</span>
                    <span>
                      {can ? (
                        <button
                          type="button"
                          className="pen"
                          aria-label={`Override ${assumptionName(a.name)}`}
                          onClick={() =>
                            setEdit({
                              row,
                              key,
                              vname: a.name,
                              label: EDITABLE_ASSUMPTIONS[a.name][0],
                              unit: EDITABLE_ASSUMPTIONS[a.name][1],
                              draft: key === "cavities" ? String(s.opts.cavities ?? a.value) : assumptionDraft(a.name, ov[key] ?? a.value),
                              err: "",
                            })
                          }
                        >
                          <Pencil />
                        </button>
                      ) : null}
                    </span>
                    {editing && edit ? (
                      <div className="are">
                        <Editor edit={edit} setEdit={setEdit} apply={apply} />
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>
        </div>
        <section className="panel" aria-label="Overrides and scenarios">
          <div className="foot">
            <div className="legend">
              <span className="src s-file">Your file</span>
              <span className="src s-shop">Shop</span>
              <span className="src s-yours">Yours</span>
              <span className="src s-typ">Typical</span>
              <span className="num">{ovKeys.length ? `${ovKeys.length} override${ovKeys.length === 1 ? "" : "s"} applied` : "No overrides"}</span>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {ovKeys.length ? (
                <button className="btn sm" type="button" disabled={recosting} onClick={() => runWith({ ...s.opts, overrides: {} }, "Overrides cleared. Engine numbers back.")}>
                  Reset overrides
                </button>
              ) : null}
              <button
                className="btn sm ink"
                type="button"
                disabled={recosting}
                onClick={() => {
                  addScenario({ label: scenarioLabel(shopName, ov), unit: exact.unit_cost_usd, qty: q, process: proc, material: exact.material, opts: s.opts });
                  toast("Saved as a scenario for this session.");
                }}
              >
                Save as scenario
              </button>
            </div>
          </div>
          <div className="gh" style={{ paddingTop: 0 }}>
            <span>Scenarios this session</span>
            <span>{s.scenarios.length}</span>
          </div>
          {s.scenarios.length ? (
            <div className="scs">
              {s.scenarios.map((x) => (
                <button
                  key={x.id}
                  type="button"
                  className="sc"
                  aria-label={`Recall ${x.label}`}
                  onClick={() =>
                    need("recall this scenario", async () => {
                      const r = await recost(x.opts);
                      if (r && x.process && x.qty != null) pick(x.process, x.material ?? null, x.qty);
                      toast(r ? `Recalled ${x.label}. Re-costed.` : "Re-cost didn’t finish. The last good numbers stay.");
                    })
                  }
                >
                  <span>{x.label}</span>
                  <b className="num">
                    {money(x.unit)}
                    {x.qty != null ? ` at ${qtyText(x.qty)}` : ""}
                  </b>
                </button>
              ))}
            </div>
          ) : (
            <p style={{ margin: "0 16px 14px", color: "var(--ink3)", fontSize: 12.5 }}>None yet. Use a shop’s rates or override a rate, then save. Lost on refresh.</p>
          )}
        </section>
      </div>
      {insp ? (
        <aside className="sheet" aria-label="Details">
          <div className="top">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
              <div>
                <h2 className="stitle">Details</h2>
                <p className="smeta">
                  {procLabel} · {qLabel} {q === 1 ? "part" : "parts"} · {unit} each
                </p>
              </div>
              <button
                ref={collapseRef}
                className="btn sm"
                type="button"
                aria-label="Hide details"
                onClick={() => {
                  setInsp(false);
                  window.setTimeout(() => railRef.current?.focus(), 0);
                }}
              >
                Hide
              </button>
            </div>
            <div style={{ marginTop: 12 }}>
              <span
                className="tabs4"
                role="tablist"
                aria-label="Details"
                onKeyDown={(e) => {
                  if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
                  const order = ["lin", "gov", "src", "aud"] as const;
                  const i = order.indexOf(itab);
                  const next = order[(i + (e.key === "ArrowRight" ? 1 : -1) + order.length) % order.length];
                  setItab(next);
                  (e.currentTarget.querySelector(`[data-t="${next}"]`) as HTMLElement | null)?.focus();
                }}
              >
                {(
                  [
                    ["lin", "How it adds up"],
                    ["gov", "How sure"],
                    ["src", "Sources"],
                    ["aud", "Your changes"],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    data-t={k}
                    type="button"
                    role="tab"
                    id={`it-${k}`}
                    aria-controls="it-panel"
                    className={cx(itab === k && "on")}
                    aria-selected={itab === k}
                    tabIndex={itab === k ? 0 : -1}
                    onClick={() => setItab(k)}
                  >
                    {label}
                  </button>
                ))}
              </span>
            </div>
          </div>
          <div className="scroll" role="tabpanel" id="it-panel" aria-labelledby={`it-${itab}`}>
            {itab === "lin" ? (
              <div className="swap" key="lin">
                <div className="gh">
                  <span>How {unit} is built</span>
                  <span>
                    {procLabel} at {qLabel}
                  </span>
                </div>
                <ol className="lin">
                  <li className="lnn">
                    <i style={{ background: "#1F4FC4", borderColor: "#1F4FC4" }} />
                    <span>
                      <b>Your file</b>
                      <small>
                        {filename} · {geo.volume_cm3.toFixed(2)} cm³ · {geo.bbox_mm.map((v) => Math.round(v * 10) / 10).join(" × ")} mm
                      </small>
                    </span>
                    <span />
                  </li>
                  {lines.map((l) => {
                    const d = l.rounding ? null : drivers.find((x) => x.name === lineDriver(l.key)) ?? null;
                    const p = provOf(d?.provenance ?? "DEFAULT", d?.rate_card);
                    return (
                      <li className="lnn" key={l.key}>
                        <i style={{ background: p.kind === "typ" ? "#fff" : p.color, borderColor: p.color }} />
                        <span>
                          <b>{l.label}</b>
                          <small>{l.rounding ? "Lines rounded to the cent" : p.label}</small>
                        </span>
                        <b className="num">{l.rounding ? signedMoney(l.v) : money(l.v)}</b>
                      </li>
                    );
                  })}
                  <li className="lnn tot">
                    <i />
                    <span>
                      <b>Unit cost</b>
                      <small>Sum of the lines</small>
                    </span>
                    <b className="num">{unit}</b>
                  </li>
                </ol>
                <p style={{ margin: "8px 12px", color: "var(--ink3)", fontSize: 12.5 }}>Hollow: typical value. Filled: from your file, a shop or you.</p>
              </div>
            ) : null}
            {itab === "gov" ? (
              <div className="swap" key="gov">
                <div className="gnum">
                  <span>{sourceSummary(exact)}</span>
                </div>
                <div className="gbar" role="img" aria-label={gov.aria}>
                  {gov.segs.map((g) => (
                    <i key={g.c} style={{ flex: `${g.n} 1 0`, background: g.c }} />
                  ))}
                </div>
                <div className="kv">
                  {gov.rows.map((r) => (
                    <React.Fragment key={r.label}>
                      <span>{r.label}</span>
                      <b className="num">{r.n}</b>
                    </React.Fragment>
                  ))}
                </div>
                <div className="gh">
                  <span>{bandTitle(conf, band)}</span>
                  <span>{lo != null && hi != null ? `${money(lo)}–${money(hi)}` : "—"}</span>
                </div>
                <div className={cx("band", conf?.validated && "val")} style={{ margin: "6px 12px 4px" }} aria-hidden="true">
                  <i />
                </div>
                <p style={{ margin: "4px 12px 8px", color: "var(--ink2)", fontSize: 13 }}>
                  {bandSub(conf)}
                </p>
                <div className="note">
                  <b>Your file</b>
                  <span>Your uploaded file and its analysis are kept for your organization.</span>
                </div>
              </div>
            ) : null}
            {itab === "src" ? (
              <div className="swap" key="src">
                <div className="gh">
                  <span>Why {unit}</span>
                  <span>Each line tagged and sourced</span>
                </div>
                {drivers.map((d) => {
                  const p = provOf(d.provenance, d.rate_card);
                  return (
                    <div className="sx" key={d.name}>
                      <div>
                        <span>
                          {driverName(d.name)} <span className={cx("src", p.cls)}>{p.label}</span>
                        </span>
                        <b className="num">{driverValue(d)}</b>
                      </div>
                      <p className="srcx">{d.source}</p>
                      {canOverrideDriver(d.name) ? (
                        <button type="button" className="lk" onClick={() => startDriverEdit(d)}>
                          Override {driverRateLabel(d.name)}
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
            {itab === "aud" ? (
              <div className="swap" key="aud">
                <div className="gh">
                  <span>Overrides this session</span>
                  <span>{ovKeys.length}</span>
                </div>
                {ovKeys.length ? (
                  <div className="sl2">
                    {ovKeys.map((k) => (
                      <div key={k}>
                        <span className="mono" style={{ fontSize: 12 }}>
                          {k}
                        </span>
                        <span>
                          <b className="num">{ov[k]}</b> <span className="src s-yours">Yours</span>
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p style={{ margin: "4px 12px", color: "var(--ink2)", fontSize: 13.5 }}>No overrides. Every number is ScaleCAD’s estimate.</p>
                )}
                <p style={{ margin: "10px 12px 0", color: "var(--ink3)", fontSize: 12.5 }}>PDF, JSON and CSV exports keep overrides with their tags.</p>
              </div>
            ) : null}
          </div>
        </aside>
      ) : (
        <button
          ref={railRef}
          className="irail"
          type="button"
          aria-label="Show details"
          onClick={() => {
            setInsp(true);
            window.setTimeout(() => collapseRef.current?.focus(), 0);
          }}
        >
          <span>Details</span>
        </button>
      )}
      <span className="sr" aria-live="polite">
        {recosting ? "Re-costing" : ""}
      </span>
    </>
  );
}
