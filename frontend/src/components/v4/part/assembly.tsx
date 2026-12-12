"use client";

/** O10: a file with several bodies. The product tree, part by part, in context. */
import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import type { PartAnalysis } from "@/lib/verify/assembly";
import { reviewAssembly, selectedEstimate, unitPrice } from "@/lib/verify/assembly-review";
import { AssemblyCoverage, AssemblyNeighbors } from "@/components/verify/assembly-neighbors";
import { R } from "../routes";
import { cx } from "../ui";
import { retryAssemblyAnalysis, retryAssemblyView, type CheckSession } from "./store";
import { PricingInputs } from "./assembly-pricing";
import { assemblyViews, serverStepText } from "./busy-state";
import { BusyNotice } from "./busy-notice";
import { MATERIAL_CLASS_LABEL, methodName, money, qtyWord, trimNum } from "./model";
import { SheetTop, type FigItem } from "./sheet-bits";
import "./part.css";
import "./assembly.css";

const StageCanvas = dynamic(() => import("@/components/verify/stage-canvas"), { ssr: false });

function verdictOf(pa: PartAnalysis | null, ready: boolean): { chip: string; label: string } {
  if (!ready || !pa) return { chip: "c-unk", label: "Not analysed" };
  if (pa.error) return { chip: "c-bad", label: "Didn't analyse" };
  if (pa.should_cost?.status === "GEOMETRY_INVALID") return { chip: "c-bad", label: "Check geometry" };
  if (unitPrice(pa) == null) return { chip: "c-warn", label: "No price" };
  if (pa.cots?.is_cots) return { chip: "c-unk", label: "Buy" };
  const v = pa.dfm_summary?.verdict;
  return v === "pass" ? { chip: "c-ok", label: "Make" } : v === "fail" ? { chip: "c-bad", label: "Can't as drawn" } : { chip: "c-warn", label: "Make, check" };
}

export function AssemblyView({ session, onPick }: { session: CheckSession; onPick: (f: File) => void }) {
  const a = session.assembly!;
  const model = a.model;
  const analysis = a.analysis;
  const ready = !!analysis;
  // Busy, or stopped on ScaleCAD's side: the analysis (sheet) and the 3D view (stage), as a part's are.
  const av = assemblyViews(session.busy, a);
  const sheetHeld = av.sheet ? (av.sheet.phase === "server" ? serverStepText(av.sheet.status).toLowerCase() : "waiting for room") : null;
  const [pick, setPick] = React.useState<string | null>(null);
  const [xray, setXray] = React.useState(false);
  const input = React.useRef<HTMLInputElement>(null);
  const review = React.useMemo(() => reviewAssembly(model.parts, analysis), [model.parts, analysis]);
  const designs = review.groups;
  const sel = designs.find((d) => d.instances.some((p) => p.id === pick)) ?? designs.find((d) => !d.analysis?.cots?.is_cots) ?? designs[0];
  const inst = sel?.instances.find((p) => p.id === pick) ?? sel?.instances[0] ?? null;
  const position = inst && sel ? sel.instances.indexOf(inst) + 1 : 0;
  const pa = inst ? review.byId.get(inst.id) ?? null : null;
  const est = selectedEstimate(pa);
  const skipped = inst ? review.skipped.get(inst.id) : null;
  const qty = sel?.instances.length ?? 0;
  const pairs = (analysis?.interference.pairs ?? []).filter((p) => inst && (p.part_a.id === inst.id || p.part_b.id === inst.id));
  const basis = analysis?.cost_context ?? a.pricing;
  const cls = basis?.material_class;
  const annual = analysis?.cost_context.assemblies_per_year;
  const lot = annual ? annual.toLocaleString("en-US") : null;
  const complete = review.total != null && review.priced === model.part_count;
  const figs: FigItem[] = ready
    ? [
        { k: "Make", v: String(review.make), s: "process estimates" },
        { k: "Buy", v: String(review.buy), s: "catalog estimates" },
        { k: "Sum of parts", v: complete ? money(review.total) : "Pending", s: complete ? (annual ? "per assembly" : "1 assembly, estimated") : `${model.part_count - review.priced} unpriced`, tone: complete ? undefined : "warn" },
      ]
    : [
        { k: "Parts", v: String(model.part_count), s: `${designs.length} designs` },
        sheetHeld
          ? { k: "Analysed", v: `0 of ${model.part_count}`, s: sheetHeld }
          : { k: "Analysed", v: `0 of ${model.part_count}`, s: a.analysisGate ? "pilot tool" : a.analyzing ? "analysing now" : a.glbLoading ? "after the 3D view" : "needs a retry", tone: "warn" },
      ];
  const s = analysis?.analysis_summary;
  const smeta = ready && s ? `${review.priced} of ${s.parts_total} priced · ${s.interference_pairs} flagged pairs · ${trimNum(s.elapsed_sec, 1)} s` : `${model.part_count} parts in the tree · ${sheetHeld ?? (a.analyzing ? "analysing…" : "not analysed")}`;
  const size = model.assembly ? model.assembly.bbox_max.map((v, i) => v - model.assembly.bbox_min[i]) : null;
  const bounds: [string, string, string, string][] = [
    ["Quantity", analysis?.boundaries.quantity ?? "Matching names can refer to different parts. Confirm revisions before ordering.", "Grouped", "s-file"],
    ["Yearly volume", lot ? `Each part count is multiplied by ${lot} assemblies. Rates assume one annual lot.` : "Prices use the counts for one build. Set assemblies per year in Pricing inputs to change the lot.", lot ? "Yours" : "One build", lot ? "s-yours" : "s-typ"],
    ["Material", "One material class applies to the made parts. Confirm the grade and local rates before requesting quotes.", a.pricing ? "Selected" : "Default", a.pricing ? "s-yours" : "s-typ"],
    ["Interference", analysis?.boundaries.interference ?? "Measurements use the positioned meshes.", "Meshes", "s-file"],
    ["Service environment", "The position of a part cannot establish operating conditions or its duty.", "Unknown", "s-typ"],
    ["Mating faces and tolerance stack-up", "The mesh cannot confirm fits or permissible tolerances. Review the controlled drawings.", "Unchecked", "s-typ"],
  ];
  const alts = (pa?.should_cost?.estimates ?? []).filter((e) => e !== est && e.unit_cost_usd != null).sort((x, y) => (x.unit_cost_usd ?? 0) - (y.unit_cost_usd ?? 0)).slice(0, 3);
  return (
    <main className="world pv assembly-view" aria-label="The assembly">
      <section className="stage" aria-label="The assembly">
        <div className="floor" />
        <div className="hud">
          <Link href={R.parts} style={{ fontSize: 12.5, textDecoration: "none", marginBottom: 2 }}>
            ‹ Parts
          </Link>
          <h1 title={session.file.name}>{session.file.name}</h1>
          <span className="num">
            Assembly · {model.part_count} parts · {designs.length} designs{size ? ` · ${size.map((n) => trimNum(n, 0)).join(" × ")} mm` : ""} · {model.source_suffix.toUpperCase()}
          </span>
          <span>
            {cls && basis ? `${MATERIAL_CLASS_LABEL[cls] ?? cls} · ${basis.region} · ${a.pricing ? "pricing inputs" : "defaults"}` : "Waiting for pricing inputs"}
            {lot ? ` · ${lot} assemblies per year` : " · counts from the product tree"}
          </span>
        </div>
        <div className="ptools">
          <button className={cx("btn sm", xray && "ink")} type="button" aria-pressed={xray} aria-disabled={!a.glbUrl} onClick={() => a.glbUrl && setXray((x) => !x)} title={a.glbUrl ? "See through the parts" : "X-ray needs the 3D view"}>
            X-ray
          </button>
          <span className="session-only" title="Assembly checks are not saved to part history">Session only</span>
        </div>
        {a.glbUrl ? (
          <div className="obj" role="img" aria-label={`The assembly with the ${sel?.name.toLowerCase() ?? "part"} at ${inst?.id ?? "its position"} highlighted. Drag to turn it.`}>
            <span className="shade" />
            <StageCanvas renderUrl={null} renderKind={null} assemblyUrl={a.glbUrl} assemblySelectedId={inst?.id ?? null} bbox={null} xray={xray} hostile={false} autoOrbit={false} />
          </div>
        ) : av.stage ? (
          <div className="no3d">
            <b>No 3D view of the assembly yet</b>
            <BusyNotice view={av.stage} onRetry={av.stage.phase !== "waiting" ? () => retryAssemblyView(session.id) : undefined} />
            <span>The product tree is on the right.</span>
          </div>
        ) : a.glbLoading ? (
          <div className="no3d">
            <b>3D view loading…</b>
            <span>The product tree is on the right.</span>
          </div>
        ) : (
          <div className="no3d">
            <b>No 3D view of the assembly</b>
            <span>{a.gate === "pilot" ? "The assembly view is a pilot tool. The product tree is on the right." : a.glbError ?? "The 3D view couldn't be built."}</span>
          </div>
        )}
        {sel ? (
          <div className="position-label">
            <span className="tag" style={{ position: "static", flexDirection: "row", gap: 8, alignItems: "center", padding: "6px 12px" }}>
              <b style={{ fontSize: 13 }}>{sel.name}</b>instance {position} of {qty}
            </span>
            {pairs.length ? (
              <span className="tag" style={{ position: "static", flexDirection: "row", gap: 10, alignItems: "center", padding: "6px 12px" }}>
                <span>{pairs.filter((p) => p.type !== "contact").length} overlap</span>
                <span>{pairs.filter((p) => p.type === "contact").length} contact</span>
              </span>
            ) : null}
          </div>
        ) : null}
      </section>
      <aside className="sheet" aria-label="The assembly, part by part">
        <SheetTop title="Assembly" meta={smeta} figs={figs} />
        <div className="scroll">
          {av.sheet ? (
            <div className="swap" style={{ marginTop: 8 }}>
              <BusyNotice view={av.sheet} onRetry={av.sheet.phase !== "waiting" ? () => retryAssemblyAnalysis(session.id) : undefined} />
            </div>
          ) : a.analysisGate === "pilot" ? (
            <div className="note swap" role="alert" style={{ marginTop: 8 }}>
              <b>Assembly analysis is a pilot tool</b>
              <span>This plan covers single-part checks. The tree is here; per-part DFM, cost and interference come with a pilot or Enterprise plan.</span>
              <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <a className="btn ink sm" href="/contact">
                  Talk to us
                </a>
                <Link className="btn sm" href={R.billing}>
                  Plans
                </Link>
              </span>
            </div>
          ) : a.analysisError && !a.analyzing ? (
            <div className="note swap" role="alert" style={{ marginTop: 8 }}>
              <b>Per-part analysis didn’t finish</b>
              <span>The product tree{a.glbUrl ? " and the 3D view are" : " is"} ready. DFM, cost and interference need another try.</span>
              <span style={{ color: "var(--ink3)", fontSize: 12.5 }}>{a.analysisError}</span>
              <span>
                <button className="btn ink sm" type="button" onClick={() => retryAssemblyAnalysis(session.id)}>
                  Retry analysis
                </button>
              </span>
            </div>
          ) : null}
          {basis && !a.analysisGate && <PricingInputs id={session.id} basis={basis} busy={a.analyzing} confirmed={!!analysis} />}
          {analysis && <AssemblyCoverage analysis={analysis} />}
          <div className="gh">
            <span>Product tree</span>
            <span>{lot ? "each, at annual quantity" : "each, at the counted quantity"}</span>
          </div>
          {designs.map((d) => {
            const v = verdictOf(d.analysis, ready);
            const e = selectedEstimate(d.analysis);
            const on = sel?.key === d.key;
            const sub = !ready || !d.analysis
              ? ready ? "Choose a position to review the available results" : d.instances[0]?.tree_path ?? ""
              : d.analysis.cots?.is_cots
                ? `Standard fastener · ${d.analysis.cots.identity?.designation ?? d.analysis.cots.nominal_size ?? d.analysis.cots.kind}`
                : `${methodName(e?.process)} · ${e?.material ?? ""} · DFM ${d.analysis.dfm_summary?.verdict ?? "—"}`;
            const cost = money(d.unit);
            return (
              <button key={d.key} type="button" className={cx("mr", on && "on")} aria-pressed={on} onClick={() => setPick(d.instances[0].id)}>
                <span>
                  <b>
                    {d.name}{" "}
                    <span className="num" style={{ fontWeight: 500, color: "var(--ink3)" }}>
                      × {d.instances.length}
                    </span>
                  </b>
                  <small>{sub}</small>
                </span>
                <span className={`chip ${v.chip}`}>
                  <i />
                  {v.label}
                </span>
                <span className="c num">{cost}</span>
              </button>
            );
          })}
          {sel && inst ? (
            <div className="swap">
              <label className="position-picker">
                <span>Positioned part</span>
                <select aria-label="Positioned part" value={inst.id} onChange={(event) => setPick(event.target.value)}>
                  {designs.flatMap((design) => design.instances.map((part, index) => (
                    <option key={part.id} value={part.id}>
                      {design.name} · {index + 1} of {design.instances.length} · {part.id}
                    </option>
                  )))}
                </select>
              </label>
              <p className="mono" aria-live="polite" style={{ margin: "0 12px 2px", fontSize: 11.5, color: "var(--ink3)", overflowWrap: "anywhere" }}>
                {inst.tree_path}
              </p>
              <div className="kv">
                <span>Size</span>
                <b className="num">{inst.world?.bbox_size ? `${inst.world.bbox_size.map((n) => trimNum(n, 1)).join(" × ")} mm` : "—"}</b>
                <span>Volume</span>
                <b className="num">{inst.world?.volume != null ? `${Math.round(inst.world.volume).toLocaleString("en-US")} mm³` : "—"}</b>
                <span>B-rep faces</span>
                <b className="num">{inst.geometry_summary?.num_boundary_faces ?? "—"}</b>
                <span>Triangles</span>
                <b className="num">{inst.geometry_summary?.num_triangles?.toLocaleString("en-US") ?? "—"}</b>
                <span>Centroid, mm</span>
                <b className="num">{inst.world?.centroid ? inst.world.centroid.map((n) => trimNum(n, 1)).join(", ") : "—"}</b>
                <span>In this assembly</span>
                <b className="num">{qty} in this group</b>
              </div>
              {analysis && !pa?.error && unitPrice(pa) === null && (
                <div className="note" role="status">
                  <b>No price for {inst.id}</b>
                  <span>{skipped?.reason ?? pa?.should_cost?.reason ?? "A complete unit estimate is unavailable for this position."}</span>
                </div>
              )}
              {ready && pa && !pa.cots?.is_cots && est && unitPrice(pa) != null ? (
                <div className="note" style={{ marginTop: 4 }}>
                  <b>
                    {money(est.unit_cost_usd)} each at {pa.should_cost?.cost_quantity ?? est.quantity ?? qty} · {methodName(est.process)} · {est.material}
                  </b>
                  <span>
                    {est.lead_time ? `${Math.round(est.lead_time.low_days)}–${Math.round(est.lead_time.high_days)} days · ` : ""}
                    {est.est_error_band_pct != null ? `±${trimNum(est.est_error_band_pct, 0)}%, typical values` : "typical values"}
                    {pa.should_cost?.crossover_qty ? ` · tooling crossover ≈ ${qtyWord(Math.round(pa.should_cost.crossover_qty))} parts` : " · no tooling crossover"}
                  </span>
                  {alts.length ? (
                    <span className="kv" style={{ padding: "2px 0 0" }}>
                      {alts.map((x) => (
                        <React.Fragment key={`${x.process}-${x.material}`}>
                          <span>
                            {methodName(x.process)}, {x.material}
                            {x.dfm_verdict === "fail" ? " (after redesign)" : ""}
                          </span>
                          <b className="num">{money(x.unit_cost_usd)}</b>
                        </React.Fragment>
                      ))}
                    </span>
                  ) : null}
                </div>
              ) : null}
              {ready && pa?.cots?.is_cots && unitPrice(pa) != null ? (
                <div className="note" style={{ marginTop: 4 }}>
                  <b>Catalog purchase estimate</b>
                  <span>
                    {pa.cots.identity?.designation ?? pa.cots.nominal_size ?? pa.cots.kind} · {money(pa.cots.buy_price_usd)} each, {money(pa.cots.buy_price_range_usd[0])}–{money(pa.cots.buy_price_range_usd[1])} · {qty} in this assembly{annual ? ` · ${(qty * annual).toLocaleString("en-US")} per year` : ""}
                  </span>
                  <span style={{ color: "var(--ink3)", fontSize: 12.5 }}>Based on a common size and grade. Confirm the price with your supplier. Verify the thread on the drawing.</span>
                </div>
              ) : null}
              {ready && pa?.error ? (
                <div className="note" role="alert" style={{ marginTop: 4 }}>
                  <b>This part didn&apos;t analyse</b>
                  <span>{pa.error.message}</span>
                </div>
              ) : null}
              {ready && pa?.dfm_summary && !pa.error && pa.should_cost?.status !== "GEOMETRY_INVALID" ? (
                <>
                  <div className="gh">
                    <span>{pa.cots?.is_cots ? "Geometry checks" : "DFM"}</span>
                    <span>
                      <span className={`chip ${pa.dfm_summary.verdict === "pass" ? "c-ok" : pa.dfm_summary.verdict === "fail" ? "c-bad" : "c-warn"}`}>
                        <i />
                        {pa.dfm_summary.verdict === "pass" ? "Pass" : pa.dfm_summary.verdict === "fail" ? "Fail" : "Review"}
                      </span>
                    </span>
                  </div>
                  <p style={{ margin: "0 12px", color: "var(--ink2)", fontSize: 13 }}>
                    {pa.dfm_summary.top_issues.length ? pa.dfm_summary.top_issues.slice(0, 2).map((i) => i.message).join(" ") : pa.dfm_summary.verdict === "pass" ? "Passes DFM." : "The overall rating includes process checks. There are no findings common to all routes."}
                    {!pa.cots?.is_cots && pa.dfm_summary.best_process ? ` Leading process for this geometry: ${methodName(pa.dfm_summary.best_process).toLowerCase()}.` : ""}
                  </p>
                </>
              ) : null}
              {analysis && <AssemblyNeighbors analysis={analysis} selected={inst.id} onSelect={setPick} />}
            </div>
          ) : null}
          <div className="gh" style={{ marginTop: 6 }}>
            <span>What these numbers rest on</span>
            <span />
          </div>
          <div className="lines">
            {bounds.map(([k, t, tag, c]) => (
              <div className="ln" key={k} style={{ gridTemplateColumns: "minmax(0,1fr) auto" }}>
                <span>
                  <b style={{ display: "block", textAlign: "left" }}>{k}</b>
                  <span style={{ color: "var(--ink3)", fontSize: 12.5 }}>{t}</span>
                </span>
                <span className={`src ${c}`}>{tag}</span>
              </div>
            ))}
          </div>
          <div className="gh" style={{ marginTop: 6 }}>
            <span>Check one part on its own</span>
            <span />
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", padding: "0 12px 8px" }}>
            <button className="btn sm" type="button" onClick={() => input.current?.click()}>
              Choose file
            </button>
            <input
              ref={input}
              type="file"
              accept=".step,.stp,.stl,.iges,.igs"
              aria-label="Choose a CAD file to check"
              tabIndex={-1}
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) onPick(f);
              }}
            />
          </div>
        </div>
      </aside>
    </main>
  );
}
