"use client";

/**
 * F7 · Compare: every priced method side by side, either at the selected and
 * endpoint quantities, or at one quantity under each rate set (typical and
 * each shop, one real engine run each). Each cell opens in the sheet with its
 * lines and tagged drivers, and can be edited line by line.
 */
import * as React from "react";
import { useSearchParams } from "next/navigation";
import { estimateInterval } from "@/lib/cost-range";
import { cx } from "../ui";
import { gradeKey, hasFinishedPrice, readyToMake } from "../part/operation-coverage";
import {
  compactRange,
  breakdownChoice,
  changeText,
  compareByQty,
  compareByRates,
  crossoverSentence,
  driverValue,
  governance,
  lineRows,
  methodsAt,
  provOf,
  redesignNote,
  sumCheck,
  type CompareRow,
} from "./derive";
import { canRecost, currentRunsSig, getWb, recost, runRateSets, useShops, useWb } from "./session";
import { wbRecord } from "./cost-url";
import { WbHead, WbLink, useNeedFile, useToast, useWbNav, wbHref } from "./chrome";
import { baseMeta, rateMeta, useShopName } from "./decision";
import { driverName, methodName, money, qtyText, signedMoney } from "./words";
import type { TabProps } from "./workbench";

let modeMem: "qty" | "shop" = "qty";

type Pick = { process: string; material: string; qty: number; run: string };

export function CompareTab({ part, qty }: TabProps) {
  const s = useWb();
  const { shops } = useShops();
  const { need } = useNeedFile();
  const nav = useWbNav();
  const toast = useToast();
  const shopName = useShopName();
  const report = s.report;
  const [mode, setModeState] = React.useState<"qty" | "shop">(modeMem);
  const setMode = (m: "qty" | "shop") => {
    modeMem = m;
    setModeState(m);
    setPicked(null);
  };
  const [picked, setPicked] = React.useState<Pick | null>(null);
  const params = useSearchParams();
  const proc = params.get("proc");
  const material = params.get("material");
  const byQty = React.useMemo(() => compareByQty(report, qty), [report, qty]);
  const qc = qty != null && byQty.sizes.includes(qty) ? qty : null;
  const curRun = s.opts.shop ?? "base";
  const runIds = ["base", ...shops.map((x) => x.id)];
  const runReport = (id: string) => (id === curRun ? report : s.runsSig === currentRunsSig() ? s.runs[id]?.report ?? null : null);
  const runPhase = (id: string) => (id === curRun ? "done" : s.runsSig === currentRunsSig() ? s.runs[id]?.phase ?? "idle" : "idle");
  // The no-shop run is priced at the org's published rate card when there is one ("Your rates v1"), else typical rates.
  const card = report?.rate_card?.version ?? null;
  const runName = (id: string) => (id === "base" ? (card != null ? `Your rates v${card}` : "Typical") : shops.find((x) => x.id === id)?.name ?? id);
  const byRates = React.useMemo(
    () => (qc != null ? compareByRates(runIds.map((id) => ({ id, report: runReport(id) })), qc) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [qc, s.runs, s.runsSig, report, shops, curRun],
  );
  const missing = runIds.filter((id) => runPhase(id) === "idle" || runPhase(id) === "error");
  const running = runIds.some((id) => runPhase(id) === "running");
  const startRuns = React.useCallback(() => {
    need("price it under each rate set", () => void runRateSets(shops));
  }, [need, shops]);

  const rows = mode === "qty" ? byQty.rows : byRates;
  const active = report && qc != null ? breakdownChoice(methodsAt(report, qc), proc, material) : null;
  const alternate = picked && picked.run !== curRun && rows.some(r =>
    gradeKey(r) === gradeKey(picked) && r.cells.some(c => c.qty === picked.qty && c.run === picked.run && c.estimate));
  const pick = alternate ? picked : active && qc != null
    ? { process: active.process, material: active.material, qty: qc, run: curRun } : null;
  const choose = (next: Pick) => {
    if (next.run !== curRun) {
      setPicked(next);
      return;
    }
    setPicked(null);
    nav(wbHref("compare", part, { ...wbRecord(s), proc: next.process, material: next.material, q: next.qty }), true);
  };
  const isPick = (row: CompareRow, q: number, run: string) => !!pick && gradeKey(pick) === gradeKey(row) && pick.qty === q && pick.run === run;

  const cellRep = pick ? runReport(pick.run) : null;
  const selected = pick && rows.find(r => gradeKey(r) === gradeKey(pick));
  const cellEst = selected?.cells.find(c => isPick(selected, c.qty, mode === "qty" ? curRun : c.run))?.estimate ?? null;
  const range = estimateInterval(cellEst);
  const cellRoute = cellEst && { proc: cellEst.process, material: cellEst.material, q: cellEst.quantity };
  const cellRecord = pick?.run === curRun ? wbRecord(s) : cellRep?.saved ? { decision: cellRep.saved.id } : null;
  const name = pick ? methodName(pick.process) : "";
  const rateLabel = pick ? (pick.run === "base" ? (card != null ? `your rates v${card}` : "typical rates") : runName(pick.run)) : "";
  const red = report ? redesignNote(report) : null;
  const priced = report ? new Set(report.estimates.filter(hasFinishedPrice).map((e) => e.process)).size : 0;
  const meta = [
    ...baseMeta(s),
    report ? (
      <>
        <b>{priced}</b> processes priced
      </>
    ) : (
      ""
    ),
    rateMeta(s, shopName),
  ];

  const sizes = byQty.sizes;
  const comparison = sizes.length > 2 ? "Change compares the smallest and largest orders" : sizes.length > 1 ? "Smallest and largest priced orders" : "";
  const header = mode === "qty"
    ? sizes.map(q => qtyText(q) + (q === 1 ? " part" : " parts"))
    : runIds.map(runName);
  if (mode === "qty" && sizes.length > 1) header.push(sizes.length > 2 ? "First to last" : "Change");

  return (
    <>
      <WbHead tab="compare" part={part} meta={meta} />
      <div className="wb-main">
        <section className="panel" style={{ padding: "12px 14px" }} aria-label="Compare by">
          <div className="ctl">
            <span className="lab" id="cmp-by">
              Compare by
            </span>
            <span className="seg" role="group" aria-labelledby="cmp-by">
              <button type="button" className={cx(mode === "qty" && "on")} aria-pressed={mode === "qty"} onClick={() => setMode("qty")}>
                Quantity
              </button>
              <button type="button" className={cx(mode === "shop" && "on")} aria-pressed={mode === "shop"} onClick={() => setMode("shop")}>
                Rates
              </button>
            </span>
            <span style={{ color: "var(--ink3)", fontSize: 12.5 }}>{mode === "qty" ? comparison : `Each rate set is its own engine run, at ${qc != null ? qtyText(qc) : "—"}`}
              {mode === "shop" && running ? " · pricing…" : ""}</span>
          </div>
        </section>
        <section className="panel" aria-labelledby="cmp-h">
          <div className="ph">
            <h2 id="cmp-h">
              {mode === "qty"
                ? sizes.length ? `Each process at ${sizes.map(qtyText).join(" / ")}` : "No finished prices"
                : `Each process at ${qc != null ? qtyText(qc) : "—"}, ${runIds.length} rate sets`}
            </h2>
            <span>{mode === "qty" ? "Pick a price to see its costs" : "Estimates from example shop profiles"}</span>
          </div>
          {mode === "shop" && missing.length && !running && !runIds.some((id) => runPhase(id) === "error") ? (
            <div className="empty" style={{ padding: "22px 24px" }}>
              <b>Each rate set is a fresh engine run</b>
              <span>
                {missing.length === 1 ? "1 more run" : `${missing.length} more runs`}, one after another, each saved to Cost records.{s.file || canRecost() ? "" : " Needs the CAD file."}
              </span>
              <button className="btn sm ink" type="button" onClick={startRuns}>
                Price with each rate set
              </button>
            </div>
          ) : null}
          {mode === "shop" && runIds.some((id) => runPhase(id) === "error") && !running ? (
            <div className="errx" role="alert">
              <b>A rate set didn’t finish</b>
              <span>{runIds.filter((id) => runPhase(id) === "error").map(runName).join(", ")}: no numbers yet.</span>
              <span>
                <button className="btn sm ink" type="button" onClick={startRuns}>
                  Try again
                </button>
              </span>
            </div>
          ) : null}
          <div className="ctw">
            <table className="ct">
              <thead>
                <tr>
                  <th style={{ width: "36%" }}>Process</th>
                  {header.map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody aria-live="polite">
                {rows.map((r) => (
                  <tr key={gradeKey(r)}>
                    <td className="nm">
                      <b>{r.name}</b>
                      <small>{r.sub}</small>
                    </td>
                    {r.cells.map((c) => {
                      const on = isPick(r, c.qty, mode === "qty" ? curRun : c.run);
                      const run = mode === "qty" ? curRun : c.run;
                      const busy = mode === "shop" && runPhase(c.run) === "running";
                      return (
                        <td key={`${c.run}-${c.qty}`}>
                          <button
                            type="button"
                            className={cx("cell", on && "on")}
                            aria-pressed={on}
                            disabled={c.unit == null}
                            aria-label={`Open ${r.name}${rows.some(row => row !== r && row.process === r.process) ? " · " + r.material : ""} at ${qtyText(c.qty)}${mode === "shop" ? `, ${runName(c.run)}` : ""} in the sheet`}
                            onClick={() => choose({ process: c.process, material: r.material, qty: c.qty, run })}
                          >
                            <b className="num">{busy ? "…" : c.unit != null ? money(c.unit) : "—"}</b>
                            <small className="num">{mode === "qty" ? c.range : c.unit != null ? runName(c.run).split(" ")[0] : ""}</small>
                            {c.unit != null ? (
                              <span className="ar2" aria-hidden="true">
                                ›
                              </span>
                            ) : null}
                          </button>
                        </td>
                      );
                    })}
                    {mode === "qty" && sizes.length > 1 ? (
                      <td className={cx("d num", changeText(r.change).cls)}>{changeText(r.change).text}</td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        {report ? (
          <section className="panel" aria-labelledby="lev-h">
            <div className="ph">
              <h2 id="lev-h">Negotiation lever</h2>
              <span>From the engine’s decision</span>
            </div>
            <div className="lev">
              <span>{crossoverSentence(report) || "The engine made no pick in this run."}</span>
              {red ? (
                <span>
                  <b>{red.title}.</b> Its prices assume a redesigned part.
                </span>
              ) : null}
            </div>
          </section>
        ) : null}
      </div>
      <aside className="sheet" aria-label="This cell, line by line">
        <div className="top">
          <h2 className="stitle">{pick ? `${name} at ${qtyText(pick.qty)}` : "Selection unavailable"}</h2>
          <p className="smeta">
            {cellEst ? `${cellEst.material} · ${rateLabel} · ${readyToMake(cellEst) ? "can make as drawn" : "if redesigned"}` : `No finished price${proc ? " for " + methodName(proc) : ""}${material ? " · " + material : ""}${qty ? " at " + qtyText(qty) : ""}.`}
          </p>
          {cellEst ? (
            <div className="figs" aria-live="polite">
              <div className="fig">
                <span>Cost each</span>
                <b className="num">{money(cellEst.unit_cost_usd)}</b>
                <small className="num">{compactRange(cellEst)}</small>
              </div>
              <div className="fig">
                <span>From your data</span>
                <b className="num">
                  {governance(cellEst.drivers).grounded} of {cellEst.drivers.length}
                </b>
                <small>drivers</small>
              </div>
              <div className="fig">
                <span>DFM</span>
                <b className={cx("num", readyToMake(cellEst) ? "ok" : "warn")} style={{ fontSize: 16 }}>
                  {readyToMake(cellEst) ? "Ready" : "Redesign"}
                </b>
              </div>
            </div>
          ) : null}
          {range.basis && <p className="smeta">{range.basis} · {money(range.lo)}–{money(range.hi)}</p>}
        </div>
        <div className="scroll">
          {cellEst ? (
            <>
              <div className="gh">
                <span>Lines</span>
                <span>Sum = cost each</span>
              </div>
              <div className="sig">
                {lineRows(cellEst).map((l) => (
                  <React.Fragment key={l.key}>
                    <span style={l.rounding ? { color: "var(--ink3)" } : undefined}>{l.label}</span>
                    <b className="num">{l.rounding ? signedMoney(l.v) : money(l.v)}</b>
                  </React.Fragment>
                ))}
                <span className="t">Sum of the lines</span>
                <b className={cx("t num", sumCheck(cellEst).coherent ? "" : "bdt")}>
                  {money(sumCheck(cellEst).sum)}
                  {sumCheck(cellEst).coherent ? "" : ` ≠ ${money(cellEst.unit_cost_usd)}`}
                </b>
              </div>
              {sumCheck(cellEst).note ? <p style={{ margin: "0 12px 8px", color: "var(--ink3)", fontSize: 12.5 }}>{sumCheck(cellEst).note}</p> : null}
              <div className="gh">
                <span>Drivers</span>
                <span>Tagged</span>
              </div>
              {cellEst.drivers.map((d) => {
                const p = provOf(d.provenance, d.rate_card);
                return (
                  <div className="dl2" key={d.name}>
                    <span>{driverName(d.name)}</span>
                    <span className={cx("src", p.cls)}>{p.label}</span>
                    <b className="num">{driverValue(d)}</b>
                  </div>
                );
              })}
              <div style={{ padding: 12, display: "flex", gap: 8, flexWrap: "wrap" }}>
                {pick && pick.run === curRun ? (
                  <WbLink className="btn ink sm" href={wbHref("glass", part, { ...cellRecord, ...cellRoute })}>
                    Edit line by line
                  </WbLink>
                ) : pick ? (
                  <button
                    className="btn ink sm"
                    type="button"
                    onClick={() =>
                      need(`bind ${runName(pick.run)} and edit it`, async () => {
                        const r = await recost({ ...s.opts, shop: pick.run === "base" ? null : pick.run });
                        if (r) nav(wbHref("glass", part, { ...wbRecord(getWb()), ...cellRoute }));
                        else toast("Re-cost didn’t finish. The last good numbers stay.");
                      })
                    }
                  >
                    Edit line by line
                  </button>
                ) : null}
                {pick && cellRecord ? (
                  <WbLink className="btn sm" href={wbHref("decision", part, { ...cellRecord, ...cellRoute })}>
                    See the curve
                  </WbLink>
                ) : null}
              </div>
              <p style={{ margin: "0 12px", color: "var(--ink3)", fontSize: 12.5 }}>
                Opened for the cell you picked: {name} at {pick ? qtyText(pick.qty) : ""}
                {pick && pick.run !== curRun ? `, ${runName(pick.run)}` : ""}.
              </p>
            </>
          ) : (
            <p className="smeta" style={{ margin: "8px 12px" }}>
              {running ? "Pricing each rate set…" : "Pick a priced cell to see its lines and drivers."}
            </p>
          )}
        </div>
      </aside>
    </>
  );
}
