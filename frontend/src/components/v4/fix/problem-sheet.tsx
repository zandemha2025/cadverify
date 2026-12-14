"use client";

/** K1: one problem on the part. What was measured, what each method needs, why, the fix, and what fixing it unlocks. */
import * as React from "react";
import { useRouter } from "next/navigation";
import { cx } from "../ui";
import { setPendingFile, CAD_ACCEPT } from "../pending-file";
import { setPendingRevision } from "../part/revision-link";
import { R } from "../routes";
import { usePart } from "../part/ctx";
import { classLabel } from "../part/sheet-bits";
import { qtyWord } from "../part/model";
import { useFix } from "./ctx";
import { alternativeOf, fixText, methodHead, needText, plainReason, problemFigs, ruleOf, shortText, type Problem } from "./problems";
import { unlockOf, unlockQty, unlockRows } from "./rank";
import { canFixLine, fixRoute } from "./capabilities";
import { processLabel } from "../part/model";
import "./fix.css";
import { inText } from "../units/units";
import { useUnits } from "../units/use-units";

export function blocksChip(p: Problem, total: number): { text: string; tone: string } {
  if (p.severity === "error") {
    if (p.universal || (total > 0 && p.blocks.length >= total)) return { text: "Blocks every process", tone: "c-bad" };
    return { text: `Blocks ${p.blocks.length} ${p.blocks.length === 1 ? "process" : "processes"}`, tone: "c-bad" };
  }
  const n = p.warns.length;
  if (p.universal && !n) return { text: "Flags every process", tone: "c-warn" };
  return { text: `Flags ${n} ${n === 1 ? "process" : "processes"}`, tone: "c-warn" };
}

/** The roving radio list: arrows move and pick, Home and End jump. */
export function roving<T>(list: T[], i: number, pick: (j: number) => void) {
  return (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const k = e.key;
    const j = k === "ArrowDown" || k === "ArrowRight" ? (i + 1) % list.length : k === "ArrowUp" || k === "ArrowLeft" ? (i - 1 + list.length) % list.length : k === "Home" ? 0 : k === "End" ? list.length - 1 : -1;
    if (j < 0) return;
    e.preventDefault();
    const g = e.currentTarget.closest("[role=radiogroup]");
    pick(j);
    window.setTimeout(() => (g?.querySelectorAll<HTMLButtonElement>("[role=radio]")[j])?.focus(), 0);
  };
}

/** Upload a fixed file: it's checked like any upload, saved, and becomes this part's next revision. */
export function useUploadFixed(problemId: string | null = null) {
  const router = useRouter();
  const part = usePart();
  const fromKey = part.data.key;
  const fromName = part.data.fileName;
  const input = React.useRef<HTMLInputElement>(null);
  const el = (
    <input
      ref={input}
      type="file"
      accept={CAD_ACCEPT}
      aria-label="Choose the fixed CAD file"
      tabIndex={-1}
      style={{ display: "none" }}
      onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        if (!f) return;
        setPendingFile(f, "check");
        if (fromKey) setPendingRevision({ key: fromKey, name: fromName, problem: problemId });
        router.push(R.check);
      }}
    />
  );
  return { el, pick: () => input.current?.click() };
}

export function ProblemSheet() {
  const p = usePart();
  const fx = useFix();
  const up = useUploadFixed(fx.problem?.id ?? null);
  // Lengths follow the person's unit (mm or in); the engine's findings stay in mm.
  const { unit } = useUnits();
  const P = fx.problem;
  if (!P) {
    return (
      <>
        <div className="top">
          <h2 className="stitle">Not on this part</h2>
          <p className="smeta">This check didn’t report that problem.</p>
        </div>
        <div className="scroll">
          <p className="kplain">
            <button className="btn sm" type="button" onClick={() => fx.openAll()}>
              All problems on this part
            </button>
          </p>
        </div>
      </>
    );
  }
  const m = fx.method;
  const total = fx.set.processes.length || p.methods.length;
  const chip = blocksChip(P, total);
  const priced = p.methods.filter((x) => x.members.length === 1).length;
  const ut = (t: string | null | undefined) => inText(t, unit);
  const figs = problemFigs(P, m, priced || total);
  const rule = ruleOf(P, m);
  const fix = fixText(P, m, alternativeOf(p.data.validation, P));
  const uq = unlockQty(P, fx.set, p.methods, p.data.cost, p.q, p.qs);
  const u = unlockOf(P, fx.set, p.methods, uq);
  const route = fixRoute(P, fx.origin);
  const { rows, foot } = unlockRows(u, { cost: p.data.cost, methodsTotal: total, picked: m?.code ?? null, repairable: route?.kind === "repair", fixHere: route?.kind === "server" ? `ScaleCAD can ${route.fix.label.toLowerCase()} on a copy of your file, checks the copy and shows both` : null, set: fx.set });
  const at = P.id === "open" ? `today: ${p.methods.filter((x) => x.prices.size > 0).length} of ${total} priced` : `at ${qtyWord(uq)} ${uq === 1 ? "part" : "parts"}, ${classLabel(p.data.cost?.material_class).toLowerCase()}`;
  const go = route?.kind === "repair"
    ? { label: "Repair it here", run: () => fx.openAsk(P.id, "repair") }
    : route?.kind === "studio"
      ? { label: "Fix it", run: () => fx.openAsk(P.id, "studio") }
      : route?.kind === "server"
        ? { label: "Fix it here", run: () => fx.openAsk(P.id, "server") }
        : { label: "How to fix it", run: () => fx.openAsk(P.id, "upload") };
  const alt = route?.kind === "repair"
    ? { label: "Fix it in CAD", run: () => fx.openAsk(P.id, "upload") }
    : route?.kind === "studio" || route?.kind === "server"
      ? { label: "Steps for your CAD tool", run: () => fx.openAsk(P.id, "upload") }
      : { label: "Upload the fixed file", run: up.pick };
  const head = P.id === "thin" ? "Same wall, by process" : P.id === "draft" ? "Same walls, by process" : "Same problem, by process";
  const list = P.universal ? [] : P.methods;
  const mi = Math.max(0, list.findIndex((x) => x.code === m?.code));
  const count = fx.set.problems.length;
  // Step through the same list K4 shows (ranked, and for the chosen process when one is chosen).
  const only = fx.only;
  const steps = fx.shown.some((u) => u.problem.id === P.id) ? fx.shown : fx.ranked;
  const at0 = steps.findIndex((u) => u.problem.id === P.id);
  const step = (d: number) => {
    if (steps.length < 2) return;
    const next = steps[((at0 < 0 ? 0 : at0) + d + steps.length) % steps.length].problem;
    const keep = m && next.methods.some((x) => x.code === m.code) ? m.code : only && next.methods.some((x) => x.code === only) ? only : null;
    fx.openProblem(next.id, keep);
  };
  return (
    <>
      <div className="top">
        <div className="kkick">
          <span className={cx("chip", chip.tone)}>
            <i />
            {chip.text}
          </span>
          <span>
            <button className="btn sm" type="button" onClick={fx.turn} disabled={!fx.canTurn} title={fx.canTurn ? (fx.pin === "inside" ? "Turn on X-ray to see inside the part" : "Turn the part to face it") : "Needs the 3D view"}>
              Turn to it
            </button>
            {steps.length > 1 ? (
              <>
                <button className="btn sm" type="button" aria-label="Previous problem" title={`Previous problem${only ? ` for ${processLabel(only).toLowerCase()}` : ""}`} onClick={() => step(-1)} style={{ width: 32, padding: 0 }}>
                  ‹
                </button>
                <button className="btn sm" type="button" aria-label="Next problem" title={`Next problem${only ? ` for ${processLabel(only).toLowerCase()}` : ""}`} onClick={() => step(1)} style={{ width: 32, padding: 0 }}>
                  ›
                </button>
              </>
            ) : null}
            <button className="btn sm ghost" type="button" onClick={() => fx.openAll(P.id)}>
              <span className="on-desk">All {count} problems</span>
              <span className="on-phone">All {count}</span>
            </button>
          </span>
        </div>
        <h2 className="stitle">{P.title}</h2>
        <p className="smeta">{ut(P.where)}</p>
        <div className="figs" aria-live="polite">
          {figs.map((g) => (
            <div className="fig" key={g.k}>
              <span>{g.k}</span>
              <b className={cx("num", g.tone, !/^[$\d−+]/.test(g.v) && "t")}>{ut(g.v)}</b>
              <small>{ut(g.s)}</small>
            </div>
          ))}
        </div>
        <div className="kgo1">
          <button className="btn ink" type="button" onClick={go.run}>
            {go.label}
          </button>
        </div>
      </div>
      <div className="scroll">
        <div className="swap" key={`${P.id}:${m?.code ?? ""}`}>
          <p className="kplain">{ut(plainReason(P, m, total))}</p>
          <div className="krule">
            <span>Why</span>
            <span>{ut(rule.text)}</span>
            <span>Cited</span>
            <span>{rule.source}</span>
          </div>
          {/* The engine's rule names, for anyone matching this to a report or the API. */}
          <details className="kdet">
            <summary>Details</summary>
            <span>
              Engine {P.codes.length === 1 ? "rule" : "rules"}: <span className="kcode">{P.codes.join(" · ")}</span>
            </span>
          </details>
        </div>
        <div className="gh" style={{ marginTop: 6 }}>
          <span>The fix</span>
          <span />
        </div>
        <p className="kfixt">
          {ut(fix.fix)}
          {fix.alt ? <small>{ut(fix.alt)}</small> : null}
        </p>
        <div className="gh" style={{ marginTop: 6 }}>
          <span>What fixing it unlocks</span>
          <span>{p.data.cost || P.id === "open" ? at : "not priced yet"}</span>
        </div>
        {p.data.cost || P.id === "open" ? (
          <>
            <div className="kunl">
              {rows.map((r) => (
                <div className="u" key={r.k}>
                  <b>{r.k}</b>
                  <span className={cx("v num", r.ok && "ok")}>{r.v}</span>
                  <small>{r.s}</small>
                </div>
              ))}
            </div>
            <p className="kfoot">{foot}</p>
          </>
        ) : (
          <p className="kfoot">This part has an analysis only, so there are no prices to compare. Checking it again prices every process.</p>
        )}
        {list.length > 1 ? (
          <>
            <div className="gh" style={{ marginTop: 6 }}>
              <span>{head}</span>
              <span>{methodHead(P)}</span>
            </div>
            <div role="radiogroup" aria-label={head}>
              {list.map((x, i) => {
                const on = i === mi;
                const need = needText(x) ?? "—";
                return (
                  <button
                    key={x.code}
                    type="button"
                    role="radio"
                    className={cx("kmeth", on && "on")}
                    aria-checked={on}
                    tabIndex={on ? 0 : -1}
                    onClick={() => fx.setMethod(x.code)}
                    onKeyDown={roving(list, i, (j) => fx.setMethod(list[j].code))}
                  >
                    <span className="n">{x.name}</span>
                    <span className="nd num">{ut(need)}</span>
                    <span className={cx("q num", x.severity !== "error" && "w")}>{ut(shortText(P, x))}</span>
                  </button>
                );
              })}
            </div>
          </>
        ) : null}
      </div>
      <div className="kact">
        <button className="btn ink kgo" type="button" onClick={go.run}>
          {go.label}
        </button>
        <button className="btn" type="button" onClick={alt.run}>
          {alt.label}
        </button>
        {up.el}
        <small>{canFixLine(P, fx.origin)}</small>
      </div>
    </>
  );
}
