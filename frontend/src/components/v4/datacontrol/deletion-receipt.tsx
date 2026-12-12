"use client";

import * as React from "react";
import { deletionStatus } from "./api";
import { receiptLine, receiptState, type Receipt } from "./words";

/** A native modal keeps the mobile header, search and viewer tools behind the receipt. */
export function DeletionDialog({ title, onClose, showingReceipt, children }: {
  title: string;
  onClose: () => void;
  showingReceipt: boolean;
  children: React.ReactNode;
}) {
  const ref = React.useRef<HTMLDialogElement>(null);
  const id = React.useId();
  React.useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className={showingReceipt ? "dc-back gone" : "dc-back"}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onMouseDown={(event) => {
        if (event.currentTarget === event.target && !showingReceipt) onClose();
      }}
    >
      <div className="dc-dlg">
        <h2 id={id}>{title}</h2>
        {children}
      </div>
    </dialog>
  );
}

function canCheck(receipt: Receipt) {
  const state = receiptState(receipt);
  // Account deletion ends this session. A deleting administrator stays signed in.
  return receipt.scope !== "account" && state !== "complete" && state !== "failed" && state !== "unconfirmed";
}

export function DeletionReceipt({ initial }: { initial: Receipt }) {
  const [receipt, setReceipt] = React.useState(initial);
  const [cycle, setCycle] = React.useState(0);
  const [stopped, setStopped] = React.useState<string | null>(
    initial.scope === "organization" && canCheck(initial) ? "" : null,
  );
  const status = React.useRef<HTMLParagraphElement>(null);

  React.useEffect(() => {
    status.current?.focus();
  }, [initial.id]);

  React.useEffect(() => {
    if (!canCheck(initial) || (initial.scope === "organization" && !cycle)) return;
    const controller = new AbortController();
    let tries = 0;
    let timer = window.setTimeout(check, cycle ? 0 : 2000);
    async function check() {
      try {
        const next = await deletionStatus(initial.id, controller.signal);
        if (controller.signal.aborted) return;
        if (next.id !== initial.id || next.scope !== initial.scope || next.target !== initial.target) {
          throw new Error("Receipt mismatch");
        }
        setReceipt(next);
        if (!canCheck(next)) return;
        // Keep one request in flight and stop after 30 reads, even when every read succeeds.
        if (next.scope === "organization") setStopped("");
        else if (++tries < 30) timer = window.setTimeout(check, 2000);
        else setStopped("Automatic updates stopped. You can check this receipt again.");
      } catch {
        if (!controller.signal.aborted) setStopped("Couldn’t refresh this receipt. The last known status is shown.");
      }
    }
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [initial, cycle]);

  const state = receiptState(receipt);
  return (
    <>
      <p ref={status} dir="auto" tabIndex={-1} role="status" className={state === "complete" ? "dc-ok" : state === "failed" ? "dc-err" : "dc-p"}>
        {receiptLine(receipt)}
      </p>
      {stopped !== null && canCheck(receipt) ? (
        <>
          {stopped ? <p role="alert" className="dc-p">{stopped}</p> : null}
          <button className="btn sm" type="button" onClick={() => {
            status.current?.focus();
            setStopped(null);
            setCycle((current) => current + 1);
          }}>Check status</button>
        </>
      ) : null}
      <p className="dc-p" dir="auto">
        Deletion ID <bdi className="mono">{receipt.id}</bdi>. Keep this ID for support.
      </p>
      {receipt.kept.length ? (
        <details className="dc-kept">
          <summary>What stays</summary>
          <ul>
            {receipt.kept.map((line) => <li dir="auto" key={line}>{line}</li>)}
          </ul>
        </details>
      ) : null}
    </>
  );
}
