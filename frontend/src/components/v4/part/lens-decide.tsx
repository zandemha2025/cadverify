"use client";

/** Decide: record what happens next on the part's record, at a computed quantity, against a real route. */
import * as React from "react";
import Link from "next/link";
import { useAuth } from "@/components/ui/auth-provider";
import { createRfqPackage, downloadRfqPackage, type CostDecisionGovernance } from "@/lib/api";
import { fetchPartContext } from "@/lib/verify/part-context-read";
import { recordedSupplierPrice } from "@/lib/cost-disposition";
import { partFacts, rememberSupplierPrice, shareRecord } from "../records/api";
import { cadNotice, draftNext, isDraft, offerPackageDownload, singlePartPackage } from "../records/package-cad";
import { resolvedAnnualVolume } from "@/lib/verify/program-rollup";
import { afterSupplierPrice, approvalWarning } from "../records/standing";
import { supplierOrder } from "../records/supplier-order";
import { ShareDialog } from "../share/share-dialog";
import { R } from "../routes";
import { stampUtc } from "../records/words";
import { cx } from "../ui";
import { usePart } from "./ctx";
import { toolingCrossover } from "./operation-coverage";
import { estimateFor } from "./cost-selection";
import { decisionEstimate, matchDecision, pricedDecisions } from "./decision-selection";
import { quotedDollars, unitDollars } from "../measurements";
import { days, methodName, qtyWord, shortId, type DecideOption } from "./model";
import { putDisposition, reloadDecision } from "./api";
import { RunNotice, SheetTop, type FigItem } from "./sheet-bits";
import { decisionBody, enginePick, isRecordedOption, pairAt, pickWhy, recordedChoice } from "./choice";
import { SignOff } from "./signoff";
import { mustHold, normalizeSpecs } from "./specs";
import { hoursText, massText, routeResources, runLine } from "./resources";
import { inText } from "../units/units";
import { useUnits } from "../units/use-units";
import { ReadOnlyLine, useReadOnly } from "../read-only";
import { buyCompareText, buyPriceText, keepBuyingWhy, makeOrBuy, purchaseBasis, readTypedPrice, saveBuyPrice } from "./buy-price";

const LABEL: Record<string, string> = { inhouse: "Make in-house", outside: "Make outside", acquire: "Acquire capability", redesign: "Redesign", supplier: "Keep buying from our supplier" };

/** An outcome on the list: the engine's routes, plus "Keep buying from our supplier", which names none of ScaleCAD's. */
type Option = DecideOption;

function optionDollars(option: Option): string {
  return option.kind === "supplier" && option.cost != null ? quotedDollars(option.cost) : unitDollars(option.cost);
}

/** What an outcome's route takes at its quantity (machine time, material), from the engine's estimate for that process. */
function useRouteRes() {
  const p = usePart();
  const cost = p.data.cost;
  return React.useCallback(
    (route: { process: string; quantity: number; material?: string | null } | null | undefined) => {
      if (!route) return null;
      const e = route.material
        ? estimateFor(cost, { process: route.process, material: route.material }, route.quantity)
        : p.methods.find(m => m.code === route.process)?.prices.get(route.quantity);
      return routeResources(e, cost?.geometry?.volume_cm3 ?? null);
    },
    [p.methods, cost],
  );
}

function useOptions() {
  const p = usePart();
  const unavailable = !!p.data.contextError;
  const price = unavailable ? null : p.data.context?.buy_price ?? null;
  return React.useMemo(() => {
    const saved = recordedChoice(p.data.decision);
    const pick = enginePick(p.data.cost, p.q);
    const opts = pricedDecisions(p.methods, p.data.cost, p.q, p.data.machines.length, [
      p.decidePick,
      saved && { kind: saved.kind, route: saved },
      pick && { kind: pick.inHouse ? "inhouse" : "outside", route: pick },
    ]);
    // Keep buying from the supplier the part is bought from today, at what you pay (op-08).
    const at = opts.findIndex((o) => o.kind === "acquire");
    opts.splice(at < 0 ? opts.length : at, 0, {
      id: "supplier",
      kind: "supplier",
      label: "Keep buying from our supplier",
      sub: unavailable ? "Current price unavailable" : price ? `${price.source === "parts_list" ? "Saved price" : "What you pay today"} · ${buyPriceText(price)}` : "At what you pay today · no price entered yet",
      cost: price?.usd_each ?? null,
      priceSource: price?.source ?? null,
      off: unavailable,
      route: null,
    });
    return opts;
  }, [p.methods, p.data.cost, p.q, p.data.machines.length, p.data.decision, p.decidePick, price, unavailable]);
}

/** The option the record's saved outcome points at, if it's on the list. */
function savedOption(opts: Option[], gov: CostDecisionGovernance | null | undefined, q: number): Option | null {
  const exact = opts.find((o) => isRecordedOption(gov, o, q));
  if (exact) return exact;
  const basis = gov?.disposition_basis;
  if (!basis) return null;
  // Keep the same route selected at another quantity, but it is an unrecorded selection there.
  return opts.find((o) => o.kind === gov?.user_disposition && (o.kind === "supplier"
    ? !o.off && basis.supplier === true
    : !!basis.process && !!basis.material && o.route?.process === basis.process && o.route.material === basis.material)) ?? null;
}

/** The option ScaleCAD's pick at this quantity lands on (in-house when its rule keeps your machine). */
function pickOption(opts: Option[], pick: ReturnType<typeof enginePick>): Option | null {
  if (!pick) return null;
  return matchDecision(opts, { kind: pick.inHouse ? "inhouse" : "outside", route: pick });
}

/**
 * ScaleCAD's pick at this quantity. With what you pay today, it is the run's own
 * rule (make or buy against that price), so the part page and the run agree;
 * without one, the engine's pick between your machine and the cheapest outside route.
 */
function pickAt(p: ReturnType<typeof usePart>, opts: Option[]): { option: Option | null; keepBuying: string | null } {
  if (p.data.contextError) return { option: null, keepBuying: null };
  const price = p.data.context?.buy_price?.usd_each ?? null;
  const supplier = opts.find((o) => o.kind === "supplier") ?? null;
  const pair = p.costOff ? null : pairAt(p.data.cost, p.q);
  if (price != null && price > 0) {
    if (!pair) return { option: supplier, keepBuying: null };
    const make = { usd: pair.in_house.unit_cost_usd, low: pair.in_house.low_usd, high: pair.in_house.high_usd, machine: pair.in_house.machine ?? methodName(pair.in_house.process) };
    if (makeOrBuy(make, price) === "buy") return { option: supplier, keepBuying: keepBuyingWhy(make, price) };
    return { option: matchDecision(opts, { kind: "inhouse", route: pair.in_house }), keepBuying: null };
  }
  return { option: pickOption(opts, enginePick(p.data.cost, p.q)), keepBuying: null };
}

export function useDecideState() {
  const p = usePart();
  const opts = useOptions();
  const gov = p.data.decision;
  const saved = savedOption(opts, gov, p.q);
  const { option: picked, keepBuying } = pickAt(p, opts);
  // Nothing recorded yet: ScaleCAD's pick is preselected, one click to record or another to change.
  const chosen = p.decidePick ? matchDecision(opts, p.decidePick) : saved ?? (gov?.user_disposition ? null : picked);
  const isSaved = isRecordedOption(gov, chosen, p.q);
  return { opts, gov, saved, chosen, picked, keepBuying, isSaved, setPick: p.setDecidePick };
}

export function DecideTicket() {
  const p = usePart();
  const { chosen, gov, picked, isSaved } = useDecideState();
  const resOf = useRouteRes();
  const { unit } = useUnits();
  if (p.lens !== "decide" || p.interrupted) return null;
  const stale = gov && approvalWarning(gov);
  const env = p.data.runEnvironment;
  const lead = !isSaved && chosen && chosen.id === picked?.id && !p.decidePick ? "ScaleCAD’s pick · " : "";
  // On your machine the run's machine time leads and the running cost follows; outside, the price leads.
  const r = chosen?.cost != null && !chosen.jobShop ? resOf(chosen.route) : null;
  const hoursFirst = chosen?.kind === "inhouse" && r?.hoursRun != null;
  const facts = [p.q === 1 ? "1 part" : `${qtyWord(p.q)} parts`];
  if (hoursFirst && r && chosen) {
    if (r.kgRun != null) facts.push(`${massText(r.kgRun)} ${r.grade}`);
    facts.push(`${unitDollars(chosen.cost)} each`);
  } else if (r) {
    if (r.hoursRun != null) facts.push(`${hoursText(r.hoursRun)} machine time`);
    if (r.kgRun != null) facts.push(`${massText(r.kgRun)} ${r.grade}`);
  }
  return (
    <div className="ticket">
      <span style={{ color: "var(--ink3)", fontSize: 13 }}>{chosen ? `${lead}${chosen.label} · ${chosen.sub.split(" · ").slice(0, 2).join(" · ")}` : "Nothing chosen yet"}</span>
      <span className="big num">{hoursFirst && r ? `${hoursText(r.hoursRun)} machine time` : chosen?.cost != null ? `${optionDollars(chosen)} each` : "—"}</span>
      <span style={{ color: "var(--ink2)", fontSize: 13.5 }}>
        {inText(facts.join(" · "), unit)}{env && (env.sour_service || env.corrosive || env.max_temp_c != null) ? " · for the declared service conditions" : ""}
      </span>
      {isSaved ? <span className="stamp">Recorded on the part&apos;s record</span> : <span style={{ color: "var(--ink3)", fontSize: 13 }}>{chosen ? "Selection not recorded" : "No recorded selection at this quantity"}</span>}
      {isSaved && gov?.approval_status === "approved" ? (
        <span className="stamp" style={stale ? { background: "#FBF3DC", color: "var(--ink)" } : undefined}>
          {stale ? "Signed off, now out of date" : `Signed off${gov.signoff?.by ? ` by ${gov.signoff.by}` : ""}`}
        </span>
      ) : null}
    </div>
  );
}

export function DecideSheet({ note, onNoteChange, onNoteSaved }: { note: string; onNoteChange: (note: string) => void; onNoteSaved: (submitted: string) => void }) {
  const p = usePart();
  const { user } = useAuth();
  const { opts, gov, chosen, picked, keepBuying, isSaved, setPick } = useDecideState();
  const resOf = useRouteRes();
  const noteDirty = note !== (gov?.disposition_note ?? "");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [askW, setAskW] = React.useState(false);
  const [editingPrice, setEditingPrice] = React.useState(false);
  const priceDraft = editingPrice && chosen?.kind === "supplier";
  const readOnly = useReadOnly("record a part's decision");
  const groupRef = React.useRef<HTMLDivElement>(null);
  const id = p.data.decisionId;

  const oqOff = !!p.oq && Number(p.oq) > 0 && !p.qs.includes(Number(p.oq));
  const offAt = oqOff || p.costOff || !p.data.cost;
  const loadErr = !!p.data.decisionError;
  const saveOff = !chosen || chosen.off || offAt || priceDraft || loadErr || !id || (isSaved && !noteDirty) || !!busy;
  const saveLabel = isSaved && noteDirty ? "Save note" : isSaved ? "Recorded" : "Record decision";

  const record = async () => {
    if (saveOff || !chosen || !id) return;
    setBusy("save");
    setErr(null);
    try {
      const wasSaved = isSaved;
      const res = await putDisposition(id, decisionBody(gov, chosen, p.q, note), gov);
      p.patchData({ decision: p.data.decision ? { ...p.data.decision, ...res } : ({ ...res } as never) });
      if (!wasSaved) p.setCostPick(null);
      onNoteSaved(note);
      p.toast({ text: wasSaved ? `Note saved to record ${shortId(id)}` : `Recorded on record ${shortId(id)}`, link: { label: "Open", href: R.record(id) } });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The outcome wasn't saved.");
    } finally {
      setBusy(null);
    }
  };
  const withdraw = async () => {
    if (!id) return;
    setBusy("withdraw");
    setErr(null);
    try {
      const res = await putDisposition(id, { disposition: null }, gov);
      p.patchData({ decision: p.data.decision ? { ...p.data.decision, ...res } : ({ ...res } as never) });
      onNoteSaved(note);
      setPick(null);
      setAskW(false);
      p.toast({ text: "Decision withdrawn. The record stays." });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The outcome wasn't withdrawn.");
    } finally {
      setBusy(null);
    }
  };
  const retryLoad = async () => {
    if (!id) return;
    try {
      const d = await reloadDecision(id);
      p.patchData({ decision: d, decisionError: null });
    } catch (e) {
      p.patchData({ decisionError: e instanceof Error ? e.message : "Still didn't load." });
    }
  };
  // Share opens the Share dialog: who, how long, what the supplier sees (never an instant link).
  const [sharing, setSharing] = React.useState(false);
  const [cadFor, setCadFor] = React.useState<string | null>(null);
  const [receipt, setReceipt] = React.useState<{ record: string; id: string; text: string } | null>(null);
  const download = !noteDirty && !priceDraft && !offAt && offerPackageDownload(gov, isSaved);
  const pkg = async () => {
    if (!id || busy || readOnly) return;
    setBusy("zip");
    setErr(null);
    setReceipt(null);
    try {
      const made = await createRfqPackage(singlePartPackage(id, p.data.fileName, cadFor));
      const draft = isDraft(made);
      const text = (draft ? draftNext + " " : "") + cadNotice(made);
      setReceipt({ record: id, id: made.id, text });
      setCadFor(null);
      if (draft || !download) return;
      await downloadRfqPackage(made.id, made.title);
      p.toast({ text: "RFQ package downloaded. Check the contents before sending.", link: { label: "RFQ packages", href: R.pkg(made.id) } });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The ZIP didn’t download. Check RFQ packages before trying again.");
    } finally {
      setBusy(null);
    }
  };

  const pair = offAt ? null : pairAt(p.data.cost, p.q);
  const usingSupplierPrice = (p.data.context?.buy_price?.usd_each ?? 0) > 0;
  const estimate = offAt ? null : decisionEstimate(p.data.cost, chosen, p.q);
  const savedSupplier = !offAt && isSaved ? supplierOrder(gov) : null;
  const figs: FigItem[] = [];
  if (estimate && chosen) {
    figs.push({
      k: `Estimate per part at ${qtyWord(p.q)}`,
      v: unitDollars(chosen.cost),
      s: `${methodName(estimate.process)} · ${estimate.material}`,
    });
    const run = chosen.kind === "inhouse" ? resOf(chosen.route) : null;
    const lead = days(estimate.lead_time?.low_days, estimate.lead_time?.high_days);
    if (run?.hoursRun != null) {
      figs.push({ k: "Machine time", v: hoursText(run.hoursRun), s: chosen.sub.split(" · ")[0] });
    } else if (lead !== "—") {
      figs.push({ k: "Estimated lead time", v: lead });
    }
  } else if (!offAt && chosen?.jobShop && chosen.route) {
    figs.push({ k: "Job shop estimate each", v: unitDollars(chosen.cost), s: `${methodName(chosen.route.process)} · ${chosen.route.material}` });
    const lead = days(chosen.jobShop.lead_low_days, chosen.jobShop.lead_high_days);
    if (lead !== "—") figs.push({ k: "Estimated lead time", v: lead });
  } else if (savedSupplier) {
    figs.push(savedSupplier);
  } else if (!offAt && chosen?.kind === "supplier" && chosen.cost != null) {
    figs.push({
      k: "Supplier price each",
      v: optionDollars(chosen),
      s: p.data.context?.buy_price?.source === "you" ? "You entered it" : "Saved from a parts list",
    });
  }
  const owner = user?.email ?? "you";
  const crossover = p.data.cost ? toolingCrossover(p.data.cost) : null;
  const enabled = opts.filter((o) => !o.off && !offAt);
  const roving = (e: React.KeyboardEvent, o: Option) => {
    const d = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    if (!d || !enabled.length) return;
    e.preventDefault();
    const i = enabled.indexOf(o);
    const next = enabled[(i + d + enabled.length) % enabled.length];
    setPick({ kind: next.kind, route: next.route });
    requestAnimationFrame(() => groupRef.current?.querySelector<HTMLButtonElement>(`[data-opt="${next.id}"]`)?.focus());
  };
  const focusId = chosen && !chosen.off ? chosen.id : enabled[0]?.id;
  // What follows from the outcome shown (recorded, or about to be).
  const inHouseName = chosen?.kind === "inhouse" ? chosen.sub.split(" · ")[0] : null;
  const next: { text: string; link?: string; href?: string } | null =
    !chosen || chosen.off || offAt
      ? null
      : chosen.kind === "inhouse"
        ? { text: `make it on your ${inHouseName}, then log the hours and cost so the estimate is checked against the job.`, link: "Log a finished job", href: R.actuals }
        : chosen.kind === "outside"
          ? { text: "prepare a request for a quote below. You choose whether to include your CAD file." }
          : chosen.kind === "supplier"
            ? { text: "nothing changes with your supplier. The record keeps the quantity and what you pay today, so the answer can be checked again when either changes." }
            : chosen.kind === "acquire"
              ? { text: "check which parts fit the capability, then assess machine purchase costs and utilization separately.", link: "Check machine fit", href: R.triage }
              : { text: "fix what blocks it (see Process), then check the revised file." };
  const basis = gov?.disposition_basis;
  const demand = p.data.contextError ? null : resolvedAnnualVolume(p.data.context);
  const yearly = demand != null && Number.isSafeInteger(demand) && demand > 0 ? demand : null;
  const yearlyPriced = yearly != null && p.qs.includes(yearly);
  const comparison = buyCompareText(p.data.context?.buy_price, pair ? {
    usd: pair.in_house.unit_cost_usd,
    machine: pair.in_house.machine ?? methodName(pair.in_house.process),
    quantity: p.q,
  } : null, yearly);
  const specsMust = mustHold(normalizeSpecs(p.data.context?.part_specs ?? null));
  const recText = gov?.user_disposition ? [
    `${isSaved ? "Recorded" : "Previously recorded"}: ${LABEL[gov.user_disposition] ?? gov.user_disposition}`,
    basis && !basis.supplier ? `${methodName(basis.process).toLowerCase()} · ${basis.material || "material not recorded"}` : null,
    gov.disposition_updated_at && new Date(gov.disposition_updated_at).toLocaleDateString("en-US", { day: "numeric", month: "short" }),
    basis?.quantity ? `${qtyWord(basis.quantity)} ${basis.quantity === 1 ? "part" : "parts"}` : "quantity not recorded",
    basis?.supplier ? recordedSupplierPrice(basis) : null,
    shortId(id),
  ].filter(Boolean).join(" · ") : "";
  return (
    <>
      <SheetTop title="Decision" meta={`Owner ${owner} · ${isSaved ? "recorded on this part’s record" : "selection not recorded"}`} figs={figs} sure="decide" estimate={estimate} />
      <div className="scroll">
        <RunNotice />
        {p.interrupted ? null : (
          <div className="swap">
            <div className="gh">
              <span>Outcome</span>
              <span>each at {qtyWord(p.q)}</span>
            </div>
            {yearly != null && yearly !== p.q ? (
              <p className="note" role="status" style={{ margin: "0 12px 6px" }}>
                <span>
                  Annual demand is {qtyWord(yearly)} {yearly === 1 ? "part" : "parts"}. You’re viewing {qtyWord(p.q)}.{" "}
                  {yearlyPriced ? (
                    <button className="btn sm" type="button" onClick={() => { p.setQ(yearly); p.setOq(""); }}>
                      Show {qtyWord(yearly)}
                    </button>
                  ) : p.canRecheck ? (
                    <button className="btn sm" type="button" disabled={p.checking} onClick={() => p.recheck({ qty: yearly })}>
                      Price {qtyWord(yearly)}
                    </button>
                  ) : null}
                </span>
              </p>
            ) : null}
            {keepBuying ? (
              <p style={{ margin: "0 12px 6px", color: "var(--ink2)", fontSize: 13 }}>
                <b style={{ fontWeight: 600 }}>ScaleCAD’s pick:</b> keep buying. {keepBuying}
              </p>
            ) : pair && !p.data.contextError && !usingSupplierPrice ? (
              <p style={{ margin: "0 12px 6px", color: "var(--ink2)", fontSize: 13 }}>
                <b style={{ fontWeight: 600 }}>ScaleCAD’s pick:</b> {pickWhy(pair, p.q)}
              </p>
            ) : null}
            <BuyPriceBlock editing={editingPrice} setEditing={setEditingPrice} compare={comparison} />
            {p.decidePick && !chosen && !offAt ? (
              <p role="status" style={{ margin: "0 12px 8px", fontSize: 14 }}>Your selection is unavailable at {qtyWord(p.q)}. Choose another outcome or change the quantity.</p>
            ) : null}
            <div role="radiogroup" aria-label="Outcome" ref={groupRef}>
              {opts.map((o) => {
                const on = chosen?.id === o.id;
                const off = o.off || offAt;
                const takes = o.cost != null && !o.jobShop && !p.costOff ? runLine(resOf(o.route), { grade: false }) : null;
                return (
                  <button
                    key={o.id}
                    type="button"
                    role="radio"
                    data-opt={o.id}
                    className={cx("mr", on && "on", o.off && "out")}
                    aria-checked={on}
                    aria-disabled={off}
                    tabIndex={o.id === focusId ? 0 : -1}
                    onClick={() => {
                      if (!off) {
                        setPick({ kind: o.kind, route: o.route });
                        setAskW(false);
                      }
                    }}
                    onKeyDown={(e) => roving(e, o)}
                    style={offAt && !o.off ? { opacity: 0.55, cursor: "default" } : undefined}
                  >
                    <span>
                      <b>{o.label}</b>
                      <small>
                        {o.sub}
                        {picked?.id === o.id && !offAt ? " · ScaleCAD’s pick" : ""}
                      </small>
                      {takes ? <small className="num">{`${takes} for ${qtyWord(o.route?.quantity ?? p.q)}`}</small> : null}
                    </span>
                    <span />
                    <span className="c num">{p.costOff || o.cost == null ? "" : optionDollars(o)}</span>
                  </button>
                );
              })}
            </div>
            {offAt ? (
              <p className="gate" role="status">
                {p.costOff || !p.data.cost ? "Prices are needed to record a decision. Retry prices first." : `Pick ${p.qs.map(qtyWord).join(", ").replace(/, ([^,]*)$/, " or $1")} to record a decision. ${p.oq} is between computed points.`}
              </p>
            ) : null}
            {!id ? <p className="gate">This check wasn&apos;t saved as a record, so an outcome can&apos;t be recorded here.</p> : null}
            <div style={{ padding: "8px 12px 0", display: "flex", flexDirection: "column", gap: 8 }}>
              {gov?.user_disposition && !askW && !loadErr ? (
                <div className="swap" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 13 }}>
                  <span style={{ color: isSaved ? "var(--ok)" : "var(--ink2)", fontWeight: 600, overflowWrap: "anywhere" }}>{isSaved && "✓ "}{recText}</span>
                  {basis?.quantity && p.qs.includes(basis.quantity) && p.q !== basis.quantity ? (
                    <button className="btn sm" type="button" disabled={!!busy} onClick={() => {
                      p.setQ(basis.quantity);
                      p.setOq("");
                      setPick(null);
                      onNoteChange(gov.disposition_note ?? "");
                    }}>Show saved outcome</button>
                  ) : null}
                  <button className="btn sm ghost" type="button" aria-label={`Withdraw ${LABEL[gov.user_disposition] ?? "decision"}`} onClick={() => setAskW(true)} style={{ height: 26, marginLeft: "auto" }}>
                    Withdraw
                  </button>
                </div>
              ) : null}
              {!askW && !loadErr && gov?.supplier_basis_changed ? (
                <div className="supplier-warning" role="note" dir="auto">
                  <b>{gov.approval_status === "approved" ? "Prior approval" : "Supplier decision out of date"}</b>
                  {gov.signoff?.by ? <span>Signed by <bdi>{gov.signoff.by}</bdi></span> : null}
                  <span>Review the supplier price and quantity. Record the current decision before signing off.</span>
                </div>
              ) : null}
              {!askW && !loadErr && isSaved && noteDirty && <p className="gate" role="status">Save your outcome note before signing off.</p>}
              {priceDraft && <p className="gate" role="status">Save or cancel the supplier price edit before recording or signing off.</p>}
              {!askW && !loadErr && isSaved && !noteDirty && !priceDraft && !offAt && !busy ? (
                <SignOff id={id} gov={gov ?? null} onChange={(patch) => p.patchData({ decision: p.data.decision ? { ...p.data.decision, ...patch } : null })} />
              ) : null}
              {askW ? (
                <div className="swap" role="alertdialog" aria-label="Withdraw the decision" style={{ padding: "10px 12px", borderRadius: 12, background: "var(--bad-bg)", display: "flex", flexDirection: "column", gap: 8, fontSize: 13 }}>
                  <span>Withdraw this outcome? The record and its numbers stay; only the decision clears.</span>
                  <span style={{ display: "flex", gap: 6 }}>
                    <button className="btn sm ink" type="button" onClick={() => void withdraw()} disabled={busy === "withdraw"}>
                      {busy === "withdraw" ? "Withdrawing…" : "Withdraw"}
                    </button>
                    <button className="btn sm" type="button" onClick={() => setAskW(false)} autoFocus>
                      Keep
                    </button>
                  </span>
                </div>
              ) : null}
              {loadErr ? (
                <div className="swap" role="alert" style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", borderRadius: 12, background: "var(--bad-bg)", fontSize: 13 }}>
                  <span>Couldn&apos;t load the saved outcome.</span>
                  <button className="btn sm" type="button" onClick={() => void retryLoad()} style={{ marginLeft: "auto" }}>
                    Retry
                  </button>
                </div>
              ) : null}
              <label className="field">
                <span style={{ display: "flex", justifyContent: "space-between" }}>
                  Why, and what would change it
                  <span className="num" style={{ color: "var(--ink3)" }} aria-live="polite">
                    {note.length} / 1000
                  </span>
                </span>
                <textarea
                  maxLength={1000}
                  disabled={!!readOnly}
                  value={note}
                  placeholder="In-house for the first 10 while we compare binder jetting. Revisit at 100."
                  onChange={(e) => onNoteChange(e.target.value)}
                />
              </label>
              {readOnly ? <ReadOnlyLine line={readOnly} style={{ margin: 0 }} /> : null}
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                {/* it-15: a viewer isn't offered Record decision (make it outside, in-house, buy); the line above says why. */}
                {readOnly ? null : (
                  <button className="btn ink" type="button" onClick={() => void record()} disabled={saveOff}>
                    {busy === "save" ? "Recording…" : saveLabel}
                  </button>
                )}
                <span style={{ color: "var(--ink3)", fontSize: 12.5 }}>
                  Owner {owner}
                  {crossover ? ` · look again at ${qtyWord(Math.round(crossover))} parts` : ""}
                </span>
              </div>
              {err ? (
                <p role="alert" style={{ margin: 0, color: "var(--bad)", fontSize: 13 }}>
                  {err}
                </p>
              ) : null}
              {next ? (
                <p style={{ margin: 0, fontSize: 13, color: "var(--ink2)" }}>
                  <b style={{ fontWeight: 600 }}>Next:</b> {next.text}{" "}
                  {next.href ? <Link href={next.href}>{next.link}</Link> : null}
                </p>
              ) : null}
              <span style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 13 }}>
                {id ? <Link href={R.record(id)}>Open the record</Link> : null}
                <Link href={R.actuals}>How estimates get checked</Link>
              </span>
            </div>
            <div className="gh" style={{ marginTop: 8 }}>
              <span>Get it quoted</span>
              <span />
            </div>
            <div className="note" style={{ marginTop: 2 }}>
              <span>
                The ZIP uses the requirements on the saved record. It leaves out your costs and supplier price. You send the request yourself.
                {!download && <span style={{ display: "block", marginTop: 4 }}>To download here, open the current approved record and its saved choice.</span>}
                {specsMust.length ? <b style={{ display: "block", fontWeight: 600, marginTop: 4 }}>The supplier must hold {specsMust.join(", ")}.</b> : null}
                <label style={{ display: "flex", gap: 6, marginTop: 6 }}>
                  <input type="checkbox" checked={!!id && cadFor === id} disabled={!id || !!busy || !!readOnly} onChange={e => setCadFor(e.target.checked ? id : null)} />
                  Include the CAD file in the ZIP
                </label>
                {receipt && receipt.record === id ? (
                  <span role="status" style={{ display: "block", marginTop: 6 }}>
                    {receipt.text} <Link href={R.pkg(receipt.id)}>Review package</Link>
                  </span>
                ) : null}
              </span>
              <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button className="btn sm" type="button" disabled={!id || !!busy || !!readOnly} onClick={() => void pkg()}>
                  {busy === "zip" ? "Building…" : download ? "Download package (ZIP)" : "Build package"}
                </button>
                <button className="btn sm" type="button" disabled={!id} onClick={() => setSharing(true)}>
                  Share a link
                </button>
                {sharing && id ? (
                  <ShareDialog
                    target={{ kind: "record", id, name: p.data.fileName }}
                    loadPart={() => partFacts(id)}
                    create={(link) => shareRecord(id, link)}
                    onClose={() => setSharing(false)}
                  />
                ) : null}
              </span>
            </div>
            <div className="gh" style={{ marginTop: 8 }}>
              <span>Actual costs</span>
              <span />
            </div>
            <div className="note" style={{ marginTop: 2 }}>
              <span>
                Log hours and cost after the job. A method&apos;s range turns measured with 3 held-out jobs. Recalibration needs 8 real jobs <small style={{ color: "var(--ink3)" }}>Pilot</small>
              </span>
              <span>
                <Link className="btn sm" href={R.actuals}>
                  Log a finished job
                </Link>
              </span>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

/**
 * What you pay today for this part: shown with where it came from, typed or
 * cleared here (a typed price wins over a parts list's), and set against making
 * it on your machine. A changed price can put a supplier sign-off out of date.
 */
function BuyPriceBlock({ compare, editing, setEditing }: {
  compare: string | null;
  editing: boolean;
  setEditing: (value: boolean) => void;
}) {
  const p = usePart();
  const viewer = useReadOnly();
  const stored = p.data.context?.buy_price ?? null;
  const [price, setPrice] = React.useState("");
  const [per, setPer] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const priceId = React.useId();
  const perId = React.useId();
  const hintId = React.useId();
  const key = p.data.key;
  if (p.data.contextError) {
    const retry = async () => {
      if (!key || busy) return;
      setBusy(true);
      setErr(null);
      try {
        const { context, error } = await fetchPartContext(key);
        if (error) {
          setErr("Still unavailable. Try again in a moment.");
          return;
        }
        rememberSupplierPrice(key, context?.buy_price ?? null);
        p.patchData({ context, contextError: null });
      } catch {
        setErr("Still unavailable. Try again in a moment.");
      } finally {
        setBusy(false);
      }
    };
    return (
      <div className="note" role="status">
        <span>
          Couldn’t read the current supplier price. Retry before comparing it or recording a supplier decision.{" "}
          {key ? (
            <button className="btn sm" type="button" disabled={busy} onClick={retry}>
              {busy ? "Checking…" : "Retry supplier price"}
            </button>
          ) : null}
          {err ? <span> {err}</span> : null}
        </span>
      </div>
    );
  }
  const basis = stored ? purchaseBasis(stored) : null;
  const savedAt = stampUtc(stored?.updated_at);
  const edit = () => {
    setPrice(basis ? String(basis.price) : "");
    setPer(basis ? String(basis.per) : "");
    setErr(null);
    setEditing(true);
  };
  const save = async (clear: boolean) => {
    if (!key || busy) return;
    const value = clear ? null : readTypedPrice(price, per);
    if (typeof value === "string") {
      setErr(value);
      return;
    }
    // Opening a parts-list price and saving it unchanged must not relabel its source.
    if (value && basis && value.price_usd === basis.price && value.per === basis.per) {
      setEditing(false);
      return;
    }
    if (!clear && value == null) {
      setErr("Type what you pay for one, or for a number of them.");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const saved = await saveBuyPrice(key, value);
      const base = p.data.context ?? { mesh_hash: key, program: null, parent_assembly: null, units_per_parent: null, annual_volume: null, provenance: "user" as const };
      rememberSupplierPrice(key, saved);
      p.patchData({ context: { ...base, buy_price: saved } });
      setEditing(false);
      const decision = p.data.decision && afterSupplierPrice(p.data.decision, key, saved);
      const message = clear ? "Current price cleared." : "Current price saved on the part.";
      p.toast({ text: decision?.supplier_basis_changed ? `${message} Review the supplier decision again.` : `${message} The record is unchanged.` });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The price wasn’t saved.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="bp">
      <div className="bp-head">
        <span>
          <b>{stored?.source === "parts_list" ? "Price saved on this part" : "What you pay today"}</b>
          <small>{buyPriceText(stored) ?? "No price yet. With one, make or buy and the saving use it instead of an outside model price."}</small>
          {stored?.source === "parts_list" && (stored.run_id || savedAt !== "—") ? (
            <small>
              {savedAt !== "—" ? <>Saved {savedAt} </> : null}
              {stored.run_id ? <Link href={R.batch(stored.run_id)}>View original run</Link> : null}
            </small>
          ) : null}
        </span>
        {key && !editing && !viewer ? (
          <button className="btn sm" type="button" onClick={edit}>
            {stored ? "Change" : "Add a price"}
          </button>
        ) : null}
      </div>
      {compare ? <p className="bp-cmp">{compare}</p> : null}
      {editing ? (
        <form
          className="bp-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save(false);
          }}
        >
          <label htmlFor={priceId}>
            Price, US dollars
            <input id={priceId} autoComplete="off" placeholder="12.40" aria-describedby={hintId} value={price} onChange={(e) => { setPrice(e.target.value); setErr(null); }} />
          </label>
          <label htmlFor={perId}>
            Per
            <input id={perId} inputMode="numeric" autoComplete="off" placeholder="1" aria-describedby={hintId} value={per} onChange={(e) => { setPer(e.target.value); setErr(null); }} />
          </label>
          <p id={hintId} className="bp-cmp" style={{ gridColumn: "1 / -1" }}>
            Use a decimal point, as in 12.40. Enter the number of parts the price covers, or leave Per blank for one.
          </p>
          <span className="bp-acts">
            <button className="btn sm ink" type="submit" disabled={busy}>
              {busy ? "Saving…" : "Save"}
            </button>
            {stored ? (
              <button className="btn sm" type="button" disabled={busy} onClick={() => void save(true)}>
                Clear
              </button>
            ) : null}
            <button className="btn sm ghost" type="button" disabled={busy} onClick={() => setEditing(false)}>
              Cancel
            </button>
          </span>
          {err ? (
            <span role="alert" className="bp-err">
              {err}
            </span>
          ) : null}
        </form>
      ) : null}
    </div>
  );
}
