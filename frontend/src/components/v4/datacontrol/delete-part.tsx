"use client";

/**
 * Delete a part: what goes (counted from the server, not guessed), that it
 * can't be undone, that shared links stop working, and what stays. The final
 * step is the v4 ConfirmButton. After it, the receipt says what was removed
 * and, while stored files are still being removed, how far that got.
 */
import * as React from "react";
import { ConfirmButton } from "../ui";
import { forget } from "../home/data";
import { forgetLoaded } from "../records/api";
import { forgetPartSessions } from "../part/store";
import { deletePart, partDeletionPreview } from "./api";
import { fingerprint, linksLine, partRemovalLines, type PartPreview, type Receipt } from "./words";
import { useReadOnly } from "../read-only";
import { DeletionDialog, DeletionReceipt } from "./deletion-receipt";
import "./data.css";

export function DeletePartButton({
  partKey,
  fileName,
  className = "btn sm",
  label = "Delete part",
  onDeleted,
  readOnlyAs = "hidden",
}: {
  partKey: string;
  fileName: string;
  className?: string;
  label?: string;
  /** Called when the person closes the receipt. */
  onDeleted: () => void;
  /** For an org viewer, who can't delete: no button, and optionally the one line saying why. */
  readOnlyAs?: "hidden" | "line";
}) {
  const [open, setOpen] = React.useState(false);
  const readOnly = useReadOnly();
  if (readOnly) {
    return readOnlyAs === "line" ? (
      <span role="note" style={{ flexBasis: "100%", fontSize: 12.5, color: "var(--ink3)" }}>
        {readOnly}
      </span>
    ) : null;
  }
  return (
    <>
      <button className={className} type="button" onClick={() => setOpen(true)} title="Delete this part, its stored file and its results">
        {label}
      </button>
      {open ? <DeletePartDialog partKey={partKey} fileName={fileName} onClose={() => setOpen(false)} onDeleted={onDeleted} /> : null}
    </>
  );
}

function DeletePartDialog({ partKey, fileName, onClose, onDeleted }: { partKey: string; fileName: string; onClose: () => void; onDeleted: () => void }) {
  const [keepCopies, setKeepCopies] = React.useState(false);
  const [preview, setPreview] = React.useState<PartPreview | null>(null);
  const [loadErr, setLoadErr] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<Receipt | null>(null);
  const [asking, setAsking] = React.useState(false);
  const receipt = done ?? preview?.already_deleted;
  const close = receipt ? onDeleted : onClose;
  const mounted = React.useRef(false);
  const removed = React.useRef<string[] | null>(null);
  // Keep the part view mounted until the user has read the receipt.
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (removed.current) forgetPartSessions(removed.current);
    };
  }, []);

  React.useEffect(() => {
    let live = true;
    setLoadErr(null);
    partDeletionPreview(partKey, keepCopies).then(
      (p) => live && setPreview(p),
      (e) => live && setLoadErr(e instanceof Error ? e.message : "What this part holds didn't load."),
    );
    return () => {
      live = false;
    };
  }, [partKey, keepCopies]);

  const confirm = async () => {
    setErr(null);
    try {
      const r = await deletePart(partKey, keepCopies);
      const gone = [partKey, ...(keepCopies ? [] : preview?.fixed_copies ?? [])];
      if (mounted.current) removed.current = gone;
      else forgetPartSessions(gone); // The person navigated away during the request.
      forget("");
      forgetLoaded();
      setDone(r);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The part wasn't deleted. Nothing was changed.");
    }
  };

  const copies = preview?.fixed_copies?.length ?? 0;
  const lines = preview ? partRemovalLines(preview, keepCopies) : [];
  const links = preview ? linksLine(preview) : null;
  return (
    <DeletionDialog title={receipt ? "Part deletion receipt" : "Delete this part"} onClose={close} showingReceipt={!!receipt}>
      <p className="dc-meta">
        {receipt ? null : <><bdi>{preview?.file_name || fileName}</bdi> · </>}Fingerprint <bdi className="mono">{fingerprint(partKey)}</bdi>
      </p>
      {receipt ? (
        <>
          <DeletionReceipt initial={receipt} />
          <div className="dc-acts">
            <button className="btn sm ink" type="button" onClick={onDeleted}>
              Done
            </button>
          </div>
        </>
      ) : loadErr ? (
        <>
          <p className="dc-err" role="alert">
            {loadErr}
          </p>
          <div className="dc-acts">
            <button className="btn sm" type="button" onClick={onClose}>
              Close
            </button>
          </div>
        </>
      ) : !preview ? (
        <p className="dc-p" role="status">
          Counting what this part holds…
        </p>
      ) : (
        <>
          <p className="dc-p">
            Everyone loses access to this part. ScaleCAD schedules cleanup of the following items.
          </p>
          <ul className="dc-list">
            {lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
          {copies ? (
            <label className="dc-check">
              <input type="checkbox" checked={keepCopies} onChange={(e) => setKeepCopies(e.target.checked)} />
              <span>
                Keep the {copies === 1 ? "copy" : `${copies} copies`} ScaleCAD fixed from it. A kept copy remains separate. Cleanup removes the original filename from its history.
              </span>
            </label>
          ) : null}
          {links ? <p className="dc-p"><b>{links}</b> Anyone who opens one sees that it isn&apos;t available.</p> : null}
          <p className="dc-warn">This can&apos;t be undone. Download anything you need first.</p>
          <details className="dc-kept">
            <summary>What stays</summary>
            <ul>
              {(preview.kept ?? []).map((k) => (
                <li key={k}>{k}</li>
              ))}
            </ul>
          </details>
          {preview.can_delete ? null : (
            <p className="dc-err" role="alert">
              {preview.reason}
            </p>
          )}
          {err ? (
            <p className="dc-err" role="alert">
              {err}
            </p>
          ) : null}
          <div className="dc-acts">
            {preview.can_delete ? (
              <ConfirmButton className="btn sm ink" label="Delete part" question="Delete it for everyone? This can't be undone." confirmLabel="Delete" onConfirm={confirm} onAsking={setAsking} />
            ) : null}
            {/* While "Delete it for everyone?" asks, its own Cancel is the only one. */}
            {asking ? null : (
              <button className="btn sm" type="button" onClick={onClose}>
                Cancel
              </button>
            )}
          </div>
        </>
      )}
    </DeletionDialog>
  );
}
