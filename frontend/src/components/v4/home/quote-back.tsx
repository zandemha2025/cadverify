"use client";

import * as React from "react";
import { supplierDollars } from "../part/buy-price";
import { WAY, wayName } from "./words";

type State = { kind: "idle" } | { kind: "sending" } | { kind: "done" } | { kind: "error"; message: string };

export function QuoteBack({ shortId, quantity, requestedProcess }: { shortId: string; quantity: number; requestedProcess: string | null }) {
  const [state, setState] = React.useState<State>({ kind: "idle" });
  const [selectedProcess, setSelectedProcess] = React.useState("");
  const process = requestedProcess || selectedProcess;
  const [unitCost, setUnitCost] = React.useState("");
  const [leadDays, setLeadDays] = React.useState("");
  const [shop, setShop] = React.useState("");
  const [contact, setContact] = React.useState("");
  const [note, setNote] = React.useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setState({ kind: "sending" });
    const payload: Record<string, unknown> = { unit_cost_usd: Number(unitCost), quantity, process };
    if (leadDays) payload.lead_days = Number(leadDays);
    if (shop.trim()) payload.shop_name = shop.trim();
    if (contact.trim()) payload.contact = contact.trim();
    if (note.trim()) payload.note = note.trim();
    try {
      const res = await fetch(`/api/public-share/s/cost/${shortId}/quote`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => null);
      if (res.ok && body?.ok && body.quantity === quantity && body.process === process) {
        setState({ kind: "done" });
      } else {
        const detail = body?.detail;
        const message = typeof detail === "string" ? detail : detail?.message ?? body?.message;
        setState({ kind: "error", message: typeof message === "string" ? message : "Could not confirm your quote. Check the link with the buyer." });
      }
    } catch {
      setState({ kind: "error", message: "No connection — try again." });
    }
  }

  if (state.kind === "done") {
    return (
      <section className="sp-quote" aria-label="Quote sent">
        <div className="gh">
          <span>Quote sent</span>
          <span />
        </div>
        <p className="sp-line" role="status">
          The buyer received your price of {supplierDollars(Number(unitCost))} each for {wayName(process)}, quantity {quantity.toLocaleString("en-US")}.
          {leadDays ? ` Lead time in days is ${leadDays}.` : ""}
        </p>
      </section>
    );
  }

  return (
    <section className="sp-quote" aria-label="Send your quote">
      <form onSubmit={submit}>
        <div className="gh">
          <span>This is my quote</span>
          <span>Quantity {quantity.toLocaleString("en-US")}</span>
        </div>
        {requestedProcess ? (
          <p className="sp-line">Requested process · <b>{wayName(requestedProcess)}</b></p>
        ) : (
          <label className="field">
            Manufacturing process
            <select required value={selectedProcess} onChange={(e) => setSelectedProcess(e.target.value)} disabled={state.kind === "sending"}>
              <option value="">Choose your process</option>
              {Object.entries(WAY).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
            </select>
          </label>
        )}
        <p className="sp-line">Enter your price per part for this quantity. The buyer will review your reply.</p>
        <label className="field">
          Price each (USD)
          <input
            type="number" step="any" min="0.0001" max="10000000" inputMode="decimal" required
            placeholder="12.75" value={unitCost}
            onChange={(e) => setUnitCost(e.target.value)}
            disabled={state.kind === "sending"}
          />
        </label>
        <label className="field">
          Lead time (days, optional)
          <input
            type="number" min="1" max="3650" inputMode="numeric" placeholder="21"
            value={leadDays} onChange={(e) => setLeadDays(e.target.value)}
            disabled={state.kind === "sending"}
          />
        </label>
        <label className="field">
          Shop (optional)
          <input type="text" placeholder="Acme Machine" maxLength={120}
            value={shop} onChange={(e) => setShop(e.target.value)}
            disabled={state.kind === "sending"} />
        </label>
        <label className="field">
          Contact (optional)
          <input type="text" placeholder="quotes@acme.com" maxLength={120}
            value={contact} onChange={(e) => setContact(e.target.value)}
            disabled={state.kind === "sending"} />
        </label>
        <label className="field">
          Note (optional)
          <input type="text" placeholder="includes finishing" maxLength={500}
            value={note} onChange={(e) => setNote(e.target.value)}
            disabled={state.kind === "sending"} />
        </label>
        {state.kind === "error" ? <p role="alert" style={{ color: "#b3261e" }}>{state.message}</p> : null}
        <button className="btn ink" type="submit" disabled={state.kind === "sending" || !unitCost || !process}>
          {state.kind === "sending" ? "Sending…" : "Send quote"}
        </button>
      </form>
    </section>
  );
}
