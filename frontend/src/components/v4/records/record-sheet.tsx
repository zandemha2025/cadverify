"use client";

/**
 * One saved record in the right sheet (board P2): what it found at a quantity,
 * the outcome (route, four choices, note, withdraw), approval (approve with a
 * note, reopen), the public link, exports, its cost inputs with their sources,
 * and the evidence. Viewers see it read-only (board P8).
 */
import * as React from "react";
import Link from "next/link";
import { SupplierReview } from "@/components/cost/SupplierReview";
import { inputMismatch } from "@/lib/cost-lines";
import { useAuth } from "@/components/ui/auth-provider";
import { canMutateWorkspace } from "@/lib/role-capabilities";
import { R } from "../routes";
import { hasFinishedPrice } from "../part/operation-coverage";
import { partViewHref } from "../part/url-state";
import { days } from "../part/model";
import { Chip, Src, cx } from "../ui";
import { approve, errorText, exportRecord, partFacts, reopen, setOutcome, shareRecord, unshareRecord, useMembers, usePartContext, useRecord } from "./api";
import { Confirm, Glyph, NotFound, PublicLink, RecSheet, Skeleton, linkStateOf } from "./common";
import { comparisonEstimate, supplierOrder } from "./supplier-order";
import {
  cheapestAt,
  costLines,
  defaultQty,
  inHouseAt,
  outcomeLocks,
  priceHeld,
  rangeOf,
  recordFacts,
  routeOptions,
  routeValue,
  supplierTerms,
  whatLine,
} from "./facts";
import { approvalWarning } from "./standing";
import { OUTCOMES, staleText, conditionsTag, conditionsText, money, num, outcomeLabel, parts, stampUtc, way, wayLower, type OutcomeKey } from "./words";

const NOTE_MAX = 1000;

export function RecordSheet({ id, toast }: { id: string; toast: (m: string) => void }) {
  const { detail, error, notFound, loading, retry } = useRecord(id);
  if (!detail) {
    return (
      <RecSheet label="The selected record" reveal>
        {notFound ? (
          <NotFound title="Record not found" back={{ label: "Back to records", href: R.records }} onRetry={() => void retry()}>
            It was removed, or the link is wrong.
          </NotFound>
        ) : error ? (
          <div className="empty" role="alert">
            <b>Couldn&apos;t load this record</b>
            <span>{error}</span>
            <span style={{ display: "flex", gap: 8, marginTop: 6 }}>
              <button type="button" className="btn sm ink" onClick={() => void retry()}>
                Retry
              </button>
            </span>
          </div>
        ) : (
          <Skeleton rows={6} label={loading ? "Loading the record" : "Loading"} />
        )}
      </RecSheet>
    );
  }
  if (priceHeld(detail)) {
    return (
      <RecSheet label="The selected record" reveal>
        <div className="top">
          <h2 className="stitle" style={{ overflowWrap: "anywhere" }}>{detail.label || detail.filename}</h2>
          <p className="idl">Record {detail.id}</p>
        </div>
        <div className="scroll">
          <div className="stale" role="note">
            <b>Price quarantined</b>
            <span>ScaleCAD cannot verify which costs calibrated this estimate. Sharing and exports are closed.
              Recheck the part before approving a new price.</span>
            <span><Link href={R.check} className="btn sm">Check the part again</Link></span>
          </div>
          <div className="gh"><span>History</span><span>{stampUtc(detail.created_at)}</span></div>
          <div className="kv">
            <span>Prior approval</span><b>{detail.approved_at ? stampUtc(detail.approved_at) : "None recorded"}</b>
            <span>Prior outcome</span><b>{detail.user_disposition_label || "None recorded"}</b>
            <span>Quarantined</span><b>{detail.stale_at ? stampUtc(detail.stale_at) : "Time unknown"}</b>
            <span>Engine</span><b>{detail.engine_version ?? "Unrecorded"}</b>
          </div>
          <div className="gh"><span>Historical estimates</span></div>
          <div className="kv">
            {(detail.result.estimates ?? []).map((line, index) => (
              <React.Fragment key={index}>
                <span>{way(line.process)} · {line.material} · {num(line.quantity)}</span>
                <b>{hasFinishedPrice(line) ? money(line.unit_cost_usd) : "No finished price"}</b>
              </React.Fragment>
            ))}
          </div>
        </div>
      </RecSheet>
    );
  }
  return <Loaded key={detail.id} detail={detail} toast={toast} />;
}

type Detail = NonNullable<ReturnType<typeof useRecord>["detail"]>;

function Loaded({ detail, toast }: { detail: Detail; toast: (m: string) => void }) {
  const { user } = useAuth();
  const canEdit = canMutateWorkspace(user?.role);
  const people = useMembers();
  const ctx = usePartContext(detail.mesh_hash);
  const r = detail.result;
  const f = recordFacts(r);
  const qs = f.quantities;
  const basis = detail.disposition_basis ?? null;
  const dec = (detail.user_disposition ?? null) as OutcomeKey | null;
  const savedNote = detail.disposition_note ?? "";
  const approved = detail.approval_status === "approved";
  const prior = approvalWarning(detail);
  const reviewSupplier = !!detail.supplier_basis_changed;

  const [q, setQ] = React.useState<number | null>(() => defaultQty(detail));
  const recorded = basis && !basis.supplier && basis.quantity === q ? basis : null;
  const options = React.useMemo(() => routeOptions(r, q, recorded, dec), [r, q, recorded, dec]);
  const shop = options.find((o) => o.jobShop);
  const offer = shop?.jobShop?.price;
  const recordedShop = shop && dec === "outside" && recorded && shop.process === recorded.process && shop.material === recorded.material ? shop.value : null;
  const basisValue = recordedShop ?? (recorded ? routeValue(recorded.process, recorded.material) : null);
  const [routePick, setRoutePick] = React.useState<string | null>(null);
  const routeVal = options.find((o) => o.value === routePick)?.value ?? (basisValue && options.some((o) => o.value === basisValue) ? basisValue : options[0]?.value ?? null);
  const route = options.find((o) => o.value === routeVal) ?? null;
  const supplier = supplierOrder(detail);
  const comparison = supplier ? comparisonEstimate(route, q) : null;
  const hasMine = q != null && inHouseAt(r, q).length > 0;
  const locks = outcomeLocks(r, route, q, hasMine);

  const [note, setNote] = React.useState(savedNote);
  const [apNote, setApNote] = React.useState("");
  const [confirm, setConfirm] = React.useState<"withdraw" | "reopen" | "supplier" | null>(null);
  const [why, setWhy] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [showSrc, setShowSrc] = React.useState(false);
  const outcomeWhy = why ?? (route?.jobShop ? locks.outside : route && locks.acquire ? `Acquire capability: ${locks.acquire}` : null);
  React.useEffect(() => setNote(detail.disposition_note ?? ""), [detail.disposition_note]);
  const dirty = note.trim() !== savedNote.trim();
  React.useEffect(() => {
    if (!confirm) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setConfirm(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirm]);

  const selected = (k: OutcomeKey) =>
    k === "supplier" ? dec === k && !reviewSupplier && !!basis?.supplier && basis.quantity === q : dec === k && !!route && route.value === basisValue;
  const differentOutcome = !!dec && !selected(dec);
  const showingOtherTerms = differentOutcome && !reviewSupplier;
  const canRestore = basis && qs.includes(basis.quantity) && (q !== basis.quantity || options.some(o => o.value === basisValue));
  const noteLocked = differentOutcome || !!busy || confirm === "supplier";
  const approveLocked = noteLocked || dirty || !!prior;
  const basisWords = (sep: string) => (!basis ? "" : basis.supplier ? `${sep}at ${num(basis.quantity)}` : `${sep}${way(basis.process)}${sep}${basis.material}${sep}at ${num(basis.quantity)}`);

  const run = async (name: string, fn: () => Promise<unknown>, ok: string) => {
    if (busy) return;
    setBusy(name);
    setErr(null);
    try {
      await fn();
      toast(ok);
      return true;
    } catch (e) {
      setErr(errorText(e, "Refresh the record to check what was saved."));
      return false;
    } finally {
      setBusy(null);
    }
  };
  const reopened = (t: string) => (approved ? `${t}; approval reopened` : t);

  const pick = (k: OutcomeKey) => {
    if (busy || !canEdit) return;
    const lock = locks[k];
    if (lock) {
      setWhy(lock);
      return;
    }
    setWhy(null);
    if (k === "supplier") {
      if (q != null) setConfirm("supplier");
      return;
    }
    setConfirm(null);
    if (selected(k) || !route || q == null) return;
    void run(k, () => setOutcome(detail.id, { disposition: k, note, quantity: q, process: route.process, material: route.material }, detail), reopened("Outcome saved"));
  };

  const saveNote = () => {
    if (!dec || !dirty || noteLocked) return;
    void run("note", () => setOutcome(detail.id, { disposition: dec, note }, detail), reopened("Note saved"));
  };

  const est = route?.est ?? null;
  const lines = costLines(est);
  const mismatch = inputMismatch(est);
  // The Rounding line isn't an input: "N of M yours" counts the lines that are.
  const inputs = lines.filter((l) => l.key !== "rounding");
  const yours = inputs.filter((l) => l.src === "yours").length;
  const range = rangeOf(est);
  const ch = q != null ? cheapestAt(r, q) : null;
  const mine = q != null ? inHouseAt(r, q)[0] ?? null : null;
  const mineRange = rangeOf(mine?.est);
  const env = ctx?.service_environment ?? null;
  const tag = conditionsTag(env);
  const condSentence =
    f.envDeclared === true ? `${conditionsText(env) ?? "Conditions were declared when it was checked"}.` : f.envDeclared === false ? "No service conditions." : "Conditions not recorded.";

  const who = (uid: number | null | undefined) => (uid == null ? "Someone" : user?.id === uid ? "You" : people?.get(uid) ?? `User ${uid}`);

  return (
    <RecSheet label="The selected record" reveal>
      <div className="top">
        <button type="button" className="btn sm back-to-rows" onClick={() => {
          const target = document.querySelector<HTMLButtonElement>("button.rec[aria-pressed=true]")
            ?? document.querySelector<HTMLButtonElement>(".rc-filters button[aria-pressed=true]");
          target?.focus({ preventScroll: true });
          target?.scrollIntoView({ block: "center" });
        }}>Back to list</button>
        <h2 className="stitle" style={{ overflowWrap: "anywhere" }}>
          {detail.label || detail.filename}
        </h2>
        <p className="smeta">
          {whatLine(f, tag)} · {stampUtc(detail.created_at)}
          {detail.mesh_hash ? <> · <Link href={R.uses(detail.mesh_hash)}>Review uses</Link></> : null}
        </p>
        <p className="idl" style={{ margin: "4px 0 0" }}>
          Record {detail.id}
          {detail.engine_version ? ` · engine ${detail.engine_version}` : ""}
        </p>
        <div className="figs" aria-live="polite" style={{ overflowWrap: "anywhere" }}>
          {supplier ? (
            <>
              <Fig {...supplier} tone={prior ? "warn" : approved ? "ok" : undefined} />
              {comparison && <Fig {...comparison} small />}
            </>
          ) : shop && q != null ? (
            <>
              <Fig k={`Job shop at ${num(q)}`} v={money(offer?.unit_cost_usd)} s={`${way(shop.process)} · ${shop.material}`} />
              <Fig small k="Job shop lead time" v={days(offer?.lead_low_days, offer?.lead_high_days)} s={offer ? "Estimate" : "No finished price"} />
              {mine && <Fig k={`In-house at ${num(q)}`} v={money(mine.usd)} s={`${mine.machine ?? "Your machine"} · ${mine.material}`} />}
            </>
          ) : mine && q != null ? (
            <>
              <Fig k={`In-house at ${num(q)}`} v={money(mine.usd)} tone="ok" s={`${mine.machine ?? "Your machine"} · ${mine.material}`} />
              <Fig k={`Cheapest at ${num(q)}`} v={ch ? money(ch.usd) : "—"} s={ch ? way(ch.process) : `Not priced at ${num(q)}`} />
              <Fig small k={`Range at ${num(q)}`} v={mineRange?.text ?? "—"} s={mineRange ? `In-house · ${mineRange.basis}` : "No range"} />
            </>
          ) : (
            <>
              <Fig k="Machine verdict" v={f.verdictLabel} tone={f.verdictTone === "unk" ? undefined : f.verdictTone} s={f.bestMachine ?? (f.inventoryDeclared ? "Your machines" : "Before machines")} />
              <Fig k={q != null ? `Cheapest at ${num(q)}` : "Cheapest"} v={ch ? money(ch.usd) : "—"} s={ch ? way(ch.process) : q != null ? `Not priced at ${num(q)}` : "No priced quantity"} />
            </>
          )}
        </div>
      </div>
      <div className="scroll swap">
        <div className="hero2">
          <span className="big" aria-hidden="true">
            <Glyph size={40} />
          </span>
          <p>{condSentence}</p>
        </div>

        {err ? (
          <p className="err2" role="alert">
            {/^nothing changed/i.test(err) ? err : `Not saved. ${err}`}
          </p>
        ) : null}

        {/* Outcome */}
        <div className="gh rc-outcome">
          <span>Outcome</span>
          <span>
            {dec ? `${outcomeLabel(dec)}${basis ? (basis.supplier ? ` · at ${num(basis.quantity)}` : ` · ${wayLower(basis.process)} · ${basis.material} at ${num(basis.quantity)}`) : ""}` : "None recorded"}
          </span>
        </div>
        {dec === "supplier" ? (
          <div className={reviewSupplier ? "stale" : "sign"} role="note">
            <b>{reviewSupplier ? "Supplier decision out of date" : "Saved supplier terms"}</b>
            <span>{supplierTerms(basis)}</span>
            {reviewSupplier ? (
              <>
                <span>{staleText("supplier_basis_changed")}. Review the current terms before signing off.</span>
                {detail.mesh_hash ? (
                  <span>
                    <Link className="btn sm" href={partViewHref(detail.mesh_hash, detail.id, "decide", q ?? basis?.quantity ?? null, null)}>
                      Review supplier price
                    </Link>
                  </span>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}
        {canEdit ? (
          <>
            <label className="row2">
              <span>Quantity</span>
              <select
                aria-label="Outcome quantity"
                value={q ?? ""}
                onChange={(e) => {
                  setConfirm(null);
                  setQ(Number(e.target.value));
                  setRoutePick(null);
                  setWhy(null);
                }}
                disabled={!qs.length || !!busy}
              >
                {qs.length ? qs.map((v) => <option key={v} value={v}>{parts(v)}</option>) : <option value="">No priced quantity</option>}
              </select>
            </label>
            <label className="row2">
              <span>Route</span>
              <span className="rc-route">
                <span aria-hidden="true" dir="auto">{route?.label ?? "No price at this quantity"}</span>
                <select
                  aria-label="Route the outcome is about"
                  value={routeVal ?? "none"}
                  disabled={!!busy}
                  onChange={(e) => {
                    setConfirm(null);
                    setRoutePick(e.target.value);
                    setWhy(null);
                  }}
                >
                  {options.length ? options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>) : <option value="none">No price at this quantity</option>}
                </select>
              </span>
            </label>
            <div className="seg4" role="radiogroup" aria-label="Outcome">
              {OUTCOMES.map((o) => {
                const on = selected(o.key);
                const lock = locks[o.key];
                return (
                  <button
                    key={o.key}
                    type="button"
                    role="radio"
                    className={cx("opt", on && "on", !!lock && "lock")}
                    aria-checked={on}
                    aria-disabled={!!lock || !!busy}
                    aria-label={o.key === "acquire" && route && q != null ? `${o.label}: ${way(route.process)}, ${route.material}, ${parts(q)}` : undefined}
                    title={lock ?? undefined}
                    onClick={() => pick(o.key)}
                  >
                    <i aria-hidden="true" />
                    {busy === o.key ? "Saving…" : o.label}
                  </button>
                );
              })}
            </div>
            {confirm === "supplier" && q != null ? (
              <SupplierReview
                recordId={detail.id}
                meshHash={detail.mesh_hash}
                quantity={q}
                approved={approved}
                busy={!!busy}
                onCancel={() => setConfirm(null)}
                onConfirm={(terms) => {
                  void run("supplier", () => setOutcome(detail.id, {
                    disposition: "supplier", note, quantity: q, expected_supplier: terms,
                  }, detail), "Supplier decision recorded").then((ok) => ok && setConfirm(null));
                }}
              />
            ) : null}
            {showingOtherTerms ? (
              <div className="stale" role="status">
                {canRestore && basis ? (
                  <>
                    <span>Choose an outcome to save this order, or return to the saved order before approving.{dirty && " Returning discards your unsaved outcome note."}</span>
                    <span>
                      <button type="button" className="btn sm" disabled={!!busy} onClick={() => {
                        setConfirm(null);
                        setQ(basis.quantity);
                        setNote(savedNote);
                        setRoutePick(null);
                        setWhy(null);
                      }}>Show saved outcome</button>
                    </span>
                  </>
                ) : (
                  <span>The saved route or quantity is unavailable. Record a new outcome before approving.</span>
                )}
              </div>
            ) : null}
            {outcomeWhy ? (
              <p className="why" role="status">
                {outcomeWhy}
              </p>
            ) : null}
            <div className="tx">
              <label htmlFor={`note-${detail.id}`}>Outcome note</label>
              <textarea
                id={`note-${detail.id}`}
                maxLength={NOTE_MAX}
                placeholder="Reason, owner, next review"
                value={note}
                disabled={!!busy}
                onChange={(e) => setNote(e.target.value)}
                aria-describedby={`note-${detail.id}-cnt`}
              />
              <span className="cnt" id={`note-${detail.id}-cnt`}>
                <span>{!dec ? (note.length ? "Choose an outcome to save this note." : "") : dirty ? <b>Unsaved. Save before approving.</b> : savedNote ? "Saved" : ""}</span>
                <span className="num">
                  {note.length}/{NOTE_MAX}
                </span>
              </span>
            </div>
            <div className="bar2">
              <button type="button" className={cx("btn sm", dec && dirty && !noteLocked && "ink")} disabled={!dec || !dirty || noteLocked} onClick={saveNote}>
                {busy === "note" ? "Saving…" : "Save note"}
              </button>
              {dec && confirm !== "withdraw" ? (
                <button type="button" className="btn sm ghost" onClick={() => setConfirm("withdraw")} disabled={!!busy}>
                  Withdraw outcome
                </button>
              ) : null}
            </div>
            {confirm === "withdraw" ? (
              <Confirm
                label="Withdraw outcome"
                question={approved ? "Withdraw the outcome? Approval reopens." : "Withdraw the outcome?"}
                action="Withdraw"
                onCancel={() => setConfirm(null)}
                onConfirm={async () => {
                  const ok = await run("withdraw", () => setOutcome(detail.id, { disposition: null }, detail), reopened("Outcome withdrawn"));
                  if (ok) setConfirm(null);
                }}
              />
            ) : null}
          </>
        ) : (
          <div style={{ padding: "6px 12px 0", display: "flex", flexDirection: "column", gap: 8 }}>
            <span className={cx("opt ro", dec && "on")} aria-label={dec ? `Recorded outcome: ${outcomeLabel(dec)}` : "No outcome recorded"}>
              <i aria-hidden="true" />
              {dec ? `${outcomeLabel(dec)}${basisWords(" · ")}` : "No outcome recorded"}
            </span>
            {savedNote ? <p style={{ margin: 0, fontSize: 13, color: "var(--ink2)", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{savedNote}</p> : null}
            <p className="ro-note" style={{ margin: 0 }}>
              Read only. Analysts and admins record outcomes, approve and share.
            </p>
          </div>
        )}

        {/* Approval */}
        <div className="gh">
          <span>Approval</span>
          <span />
        </div>
        {detail.is_stale || detail.rates?.out_of_date ? (
          <div className="stale" role="note">
            <b>Out of date</b>
            <span>
              {detail.rates?.out_of_date ? `${detail.rates.text} ` : ""}
              {detail.is_stale ? `${staleText(detail.stale_reason)}${detail.stale_at ? ` · ${stampUtc(detail.stale_at)}` : ""}. ` : ""}
              Check the part again before relying on it.
            </span>
            {detail.mesh_hash ? (
              <span>
                <Link className="btn sm" href={`${R.cost(detail.mesh_hash)}?decision=${encodeURIComponent(detail.id)}`}>
                  {detail.rates?.out_of_date ? `Re-cost at your rates v${detail.rates.current}` : "Check it again"}
                </Link>
              </span>
            ) : null}
          </div>
        ) : null}
        <div className="sign">
          {supplier && (
            <div role="group" aria-label="Supplier terms for approval" style={{ flexBasis: "100%", minWidth: 0, overflowWrap: "anywhere", fontSize: 13 }}>
              <b>{supplier.k}</b>
              <div dir="ltr">{supplier.v} · {supplier.s}</div>
            </div>
          )}
          <Chip tone={prior ? "warn" : approved ? "ok" : "unk"}>{approved ? (prior ? "Prior approval" : showingOtherTerms ? "Saved outcome approved" : "Approved") : "Not reviewed"}</Chip>
          <span>
            {approved
              ? `${who(detail.approved_by_user_id)} · ${stampUtc(detail.approved_at)}${detail.approval_note ? ` · “${detail.approval_note}”` : ""}`
              : "Analysts and admins approve."}
          </span>
          {canEdit && (approved || !prior) ? (
            approved ? (
              confirm === "reopen" ? null : (
                <button className="btn sm" type="button" onClick={() => setConfirm("reopen")} disabled={!!busy}>
                  Reopen
                </button>
              )
            ) : (
              <button
                className={cx("btn sm", !approveLocked && "ink")}
                type="button"
                disabled={approveLocked}
                onClick={() => {
                  if (approveLocked) return;
                  void run("approve", () => approve(detail.id, apNote, detail), "Approved").then((ok) => ok && setApNote(""));
                }}
              >
                {busy === "approve" ? "Approving…" : "Approve"}
              </button>
            )
          ) : null}
        </div>
        {canEdit && !prior && !approved ? (
          <label className="tx" style={{ paddingTop: 2 }}>
            Approval note
            <textarea maxLength={NOTE_MAX} placeholder="Optional" value={apNote} onChange={(e) => setApNote(e.target.value)} />
          </label>
        ) : null}
        {canEdit && !prior && !approved && dirty && !differentOutcome ? <p className="why">Save the note or restore its saved text before approving.</p> : null}
        {confirm === "reopen" ? (
          <Confirm
            label="Reopen approval"
            question="Reopen approval? The record goes back to Not reviewed."
            action="Reopen"
            onCancel={() => setConfirm(null)}
            onConfirm={async () => {
              const ok = await run("reopen", () => reopen(detail.id, detail), "Approval reopened");
              if (ok) setConfirm(null);
            }}
          />
        ) : null}

        {/* Public link */}
        <PublicLink
          shareUrl={detail.is_public ? detail.share_url : null}
          canShare={canEdit}
          blurb="For a supplier: the part, specs and quantity. Your cost only if you turn it on."
          target={{ kind: "record", id: detail.id, name: detail.label || detail.filename }}
          loadPart={() => partFacts(detail.id)}
          onCreate={(link) => shareRecord(detail.id, link)}
          onTurnOff={() => unshareRecord(detail.id)}
          toast={toast}
          link={linkStateOf(detail)}
        />

        {/* Export */}
        <div className="gh">
          <span>Export</span>
          <span />
        </div>
        <div className="acts">
          {(["pdf", "csv", "json"] as const).map((k) => (
            <button
              key={k}
              className="btn sm"
              type="button"
              disabled={!!busy}
              onClick={() => void run(k, () => exportRecord(detail.id, detail.filename, k).then((n) => n), k === "pdf" ? "PDF downloaded" : k === "csv" ? "CSV downloaded" : "JSON downloaded")}
            >
              {busy === k ? "Exporting…" : k === "pdf" ? "PDF" : k === "csv" ? "CSV of cost inputs" : "JSON"}
            </button>
          ))}
          {canEdit ? (
            <Link className="btn sm" href={`${R.packages}?pick=${encodeURIComponent(detail.id)}`}>
              RFQ package
            </Link>
          ) : null}
          <Link className="btn sm" href={`${R.compare}?a=${encodeURIComponent(detail.id)}`}>
            Compare
          </Link>
          <Link className="btn sm" href={R.actuals}>
            Log actual cost
          </Link>
          {detail.mesh_hash ? (
            <Link className="btn sm ink" href={route?.jobShop && q != null
              ? partViewHref(detail.mesh_hash, detail.id, "decide", q, null)
              : R.part(detail.mesh_hash, detail.id)}>
              Open part
            </Link>
          ) : null}
        </div>

        {/* Cost inputs */}
        <div className="gh">
          <span>Cost inputs{route && q != null ? ` · ${route.jobShop ? "Job shop · " : route.mine ? "In-house · " : ""}${way(route.process)} at ${num(q)}` : ""}</span>
          <span>{inputs.length ? `${yours} of ${inputs.length} yours` : ""}</span>
        </div>
        {mismatch && <p className="ro-note" role="status" dir="ltr">{mismatch}</p>}
        {est && lines.length ? (
          <div className="lines">
            {lines.map((l) => (
              <div className="dl" key={l.key}>
                <span>
                  {l.label}
                  {showSrc && l.source ? <small>{l.source}</small> : null}
                </span>
                <b className="num">{money(l.usd)}</b>
                <Src kind={l.src}>{l.srcLabel}</Src>
              </div>
            ))}
            <div className="dl tot">
              <span>{mismatch ? "Saved estimate" : "Each"}, at {num(q ?? 0)}</span>
              <b className="num">{money(est.unit_cost_usd)}</b>
              <span />
            </div>
          </div>
        ) : null}
        {est && lines.length ? (
          <div style={{ padding: "4px 12px 0" }}>
            <button type="button" className="btn sm ghost" aria-expanded={showSrc} onClick={() => setShowSrc((v) => !v)}>
              {showSrc ? "Hide how each input was worked out" : "Show how each input was worked out"}
            </button>
          </div>
        ) : (
          <p className="ro-note">{route?.jobShop ? "The job shop price has no cost breakdown." : q == null ? "This record has no priced quantity." : `No cost inputs at ${num(q)} for this process.`}</p>
        )}

        {/* What the record rests on */}
        <div className="gh">
          <span>What it rests on</span>
          <span />
        </div>
        <div className="kv ev">
          <span>Conditions</span>
          <b>{f.envDeclared === true ? conditionsText(env) ?? "Declared when checked" : f.envDeclared === false ? "None declared when checked" : "Not recorded"}</b>
          <span>Material class</span>
          <b>{f.material}</b>
          {f.ruledOut.length ? (
            <>
              <span>Ruled out by conditions</span>
              <b>{f.ruledOut.join(", ")}</b>
            </>
          ) : null}
          <span>Your machines</span>
          <b>{f.inventoryDeclared ? (f.bestMachine ? `Checked · fits the ${f.bestMachine}` : "Checked · none fits") : "None declared when checked"}</b>
          <span>Quantities priced</span>
          <b className="num">{qs.length ? qs.map(num).join(", ") : "None"}</b>
          {range && q != null ? (
            <>
              <span>{route?.mine ? "In-house range" : "Range"} at {num(q)}</span>
              <b className="num">
                {range.text}
                {range.pct != null ? ` · ±${range.pct}%` : ""} · {range.basis}
              </b>
            </>
          ) : null}
          <span>File</span>
          <b style={{ overflowWrap: "anywhere" }}>
            {detail.filename}
            {detail.mesh_hash ? ` · SHA-256 ${detail.mesh_hash.slice(0, 12)}…` : ""}
          </b>
        </div>
      </div>
    </RecSheet>
  );
}

function Fig({ k, v, s, tone, small }: { k: string; v: string; s?: string; tone?: "ok" | "warn" | "bad"; small?: boolean }) {
  const isText = small || !/^[$\d−-]/.test(v);
  return (
    <div className="fig">
      <span>{k}</span>
      <b className={cx("num", tone, isText && "t")}>{v}</b>
      {s ? <small>{s}</small> : null}
    </div>
  );
}
