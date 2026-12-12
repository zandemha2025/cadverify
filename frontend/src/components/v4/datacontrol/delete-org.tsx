"use client";

/**
 * Delete organization (admins only; the server checks it too). Says what goes,
 * that it can't be undone, where members end up (another organization they
 * belong to, or their own workspace), that the admin's own Pro plan is
 * cancelled with it unless they keep it, and what stays. The name must be
 * typed exactly.
 */
import * as React from "react";
import { Panel } from "../ui";
import { forget } from "../home/data";
import { forgetLoaded } from "../records/api";
import { clearCachedMeshes } from "../part/mesh-cache";
import { deleteOrg, orgDeletionPreview } from "./api";
import { nameMatches, orgMembersAfterLine, orgPlanLine, orgRemovalLines, type OrgPreview, type Receipt } from "./words";
import { DeletionDialog, DeletionReceipt } from "./deletion-receipt";
import "./data.css";

export function DeleteOrgPanel({ orgName }: { orgName: string }) {
  const [open, setOpen] = React.useState(false);
  const [preview, setPreview] = React.useState<OrgPreview | null>(null);
  const [loadErr, setLoadErr] = React.useState<string | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  const [typed, setTyped] = React.useState("");
  const [keepPlan, setKeepPlan] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<Receipt | null>(null);
  const inputId = React.useId();

  React.useEffect(() => {
    if (!open || preview) return;
    let live = true;
    orgDeletionPreview().then(
      (p) => live && setPreview(p),
      (e) => live && setLoadErr(e instanceof Error ? e.message : "What the organization holds didn't load."),
    );
    return () => {
      live = false;
    };
  }, [open, preview, attempt]);

  const cancel = () => {
    setOpen(false);
    setPreview(null);
    setTyped("");
    setLoadErr(null);
    setErr(null);
  };
  const name = preview?.name ?? orgName;
  const run = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await deleteOrg(typed, keepPlan);
      void clearCachedMeshes();
      forget("");
      forgetLoaded();
      setDone(r);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The organization wasn't deleted. Nothing was changed.");
    } finally {
      setBusy(false);
    }
  };

  if (done) return <OrgDeleted receipt={done} />;

  return (
    <>
    <Panel title="Delete organization">
      <div className="dc-pad">
        {!open ? (
          <>
            <p className="dc-p">
              Closing {name} ends access for all members and schedules file cleanup. Some records and backups remain. This can&apos;t be undone.
            </p>
            <div className="dc-acts">
              <button className="btn sm" type="button" onClick={() => setOpen(true)}>
                Delete organization…
              </button>
            </div>
          </>
        ) : loadErr ? (
          <>
            <p className="dc-err" role="alert">{loadErr}</p>
            <div className="dc-acts">
              <button className="btn sm" type="button" onClick={() => {
                setLoadErr(null);
                setAttempt((value) => value + 1);
              }}>Check again</button>
              <button className="btn sm" type="button" onClick={cancel}>Cancel</button>
            </div>
          </>
        ) : !preview ? (
          <p className="dc-p" role="status">
            Counting what {name} holds…
          </p>
        ) : (
          <>
            <p className="dc-p">Members lose access to {name}. ScaleCAD schedules cleanup of the following items.</p>
            <ul className="dc-list">
              {orgRemovalLines(preview).map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
            <p className="dc-p">{orgMembersAfterLine(preview)}</p>
            {orgPlanLine(preview, keepPlan) ? (
              <div className="dc-p" role="note">
                <b>Your plan.</b> {orgPlanLine(preview, keepPlan)}
                <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 6 }}>
                  <input type="checkbox" checked={keepPlan} onChange={(e) => setKeepPlan(e.target.checked)} />
                  Keep my Pro plan (I use it in another organization)
                </label>
              </div>
            ) : null}
            <p className="dc-warn">This can&apos;t be undone. Export records and download fixed copies you need first.</p>
            <details className="dc-kept" open>
              <summary>What stays</summary>
              <ul>
                {preview.kept.map((k) => (
                  <li key={k}>{k}</li>
                ))}
              </ul>
            </details>
            <label className="field dc-name" htmlFor={inputId}>
              {orgPlanLine(preview, keepPlan) && !keepPlan
                ? `Type the organization's name to delete it and cancel your Pro plan: ${name}`
                : `Type the organization's name to confirm: ${name}`}
              <input id={inputId} type="text" autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
            </label>
            {err ? (
              <p className="dc-err" role="alert">
                {err}
              </p>
            ) : null}
            <div className="dc-acts">
              <button className="btn sm ink" type="button" disabled={!nameMatches(typed, name) || busy} aria-busy={busy} onClick={() => void run()}>
                {busy ? "Deleting…" : orgPlanLine(preview, keepPlan) && !keepPlan ? "Delete organization and cancel plan" : "Delete organization"}
              </button>
              <button
                className="btn sm"
                type="button"
                disabled={busy}
                onClick={cancel}
              >
                Cancel
              </button>
            </div>
          </>
        )}
      </div>
    </Panel>
    {/* Room below the last panel, so it scrolls clear of the floating corner controls. */}
    <div aria-hidden="true" style={{ height: 120, flexShrink: 0 }} />
    </>
  );
}

/** Over the page (which still shows the deleted organization until it reloads): the receipt and Continue. */
function OrgDeleted({ receipt }: { receipt: Receipt }) {
  const go = () => window.location.replace(new URL("/app", window.location.origin).toString());
  return (
    <DeletionDialog title="Organization deletion receipt" onClose={go} showingReceipt>
      <DeletionReceipt initial={receipt} />
      <p className="dc-p">
        You&apos;re still signed in. Your account and other organizations stay active.
        {Number(receipt.removed.members_signed_out) > 0 ? " ScaleCAD signed out the other members." : null}
      </p>
      <div className="dc-acts">
        <button className="btn sm ink" type="button" onClick={go}>
          Continue
        </button>
      </div>
    </DeletionDialog>
  );
}
