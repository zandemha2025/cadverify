"use client";

/**
 * Home's drop target (board P1 "Start"): one CAD file goes to the check page
 * (gzipped, or a ZIP holding one part, too: the worker unpacks it); several
 * files, or a ZIP of several parts, go to a new catalog run, already picked;
 * anything else is named and refused. "Paste a link" takes a share link
 * instead; the check page imports it (the server fetches the file).
 * Drag-over shows "Drop to check it". The file or link is handed over in memory only.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { R } from "../routes";
import { FileTrustLine } from "../trust/file-line";
import { setPendingFile, setPendingLink } from "../pending-file";
import { LinkForm, useLinkImportEnabled } from "../part/link-field";
import { CAD_UPLOAD_ACCEPT } from "@/lib/cad-file";
import { cx } from "../ui";
import { UploadAccessNotice, useShell } from "../shell";
import { accessNotice } from "../upload-access";
import { useBatchAccess, useHandOffBatch } from "../many/catalog-entry";
import { batchPrompt, canStartBatch } from "../many/catalog-model";
import { classifyFiles, type HomeChoice } from "./part-choice";

/** Keep the first workspace and the returning drop zone on the same upload path. */
export function useHomeDrop() {
  const router = useRouter();
  const [drag, setDrag] = React.useState(false);
  const [drop, setDrop] = React.useState<HomeChoice | null>(null);
  const selection = React.useRef(0);
  const batch = useBatchAccess();
  const handOff = useHandOffBatch();
  const { checkBlocked, uploadAccess } = useShell();

  React.useEffect(() => () => { selection.current++; }, [checkBlocked, uploadAccess]);

  const take = async (picked: FileList | null | undefined) => {
    setDrag(false);
    if (!picked?.length) return;
    const files = Array.from(picked);
    const current = ++selection.current;
    setDrop(null);
    const choice = await classifyFiles(files);
    // Reading a ZIP can finish after another selection or leaving this page.
    if (current !== selection.current) return;
    setDrop(choice);
    if (choice.kind === "ok") {
      setPendingFile(files[0]);
      router.push(R.check);
    }
  };

  const over = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (!drag) setDrag(true);
  };
  const review = drop?.kind === "many" && canStartBatch(batch) ? () => handOff(drop.files) : null;
  const message = !drop ? null : drop.kind === "bad" ? drop.text
    : drop.kind === "many" ? batchPrompt(batch, drop.files.length, drop.parts)
    : "Checking now";
  return { drag, setDrag, take, over, drop, batch, review, message };
}

export function DropZone() {
  const router = useRouter();
  const { drag, setDrag, take, over, drop, review, message } = useHomeDrop();
  const { checkBlocked, uploadAccess } = useShell();
  const linkOn = useLinkImportEnabled();
  const [linking, setLinking] = React.useState(false);

  if (accessNotice[uploadAccess]) return <div className="panel" style={{ display: "flex", gap: 8, flexWrap: "wrap", padding: 14 }}><UploadAccessNotice /></div>;
  if (checkBlocked) return (
    <div className="panel" role="note" aria-label="Read-only access">
      <p style={{ overflowWrap: "anywhere" }}>{checkBlocked}</p>
      <Link className="btn ink" href={R.parts}>Open your parts</Link>
    </div>
  );
  if (uploadAccess === "phone") return (
    <div className="panel">
      <p>Verify your phone before choosing a file. We’ll text you a code.</p>
      <Link className="btn ink" href={R.phone + "?next=" + encodeURIComponent(R.home)}>Verify phone</Link>
    </div>
  );
  const title = drag ? "Drop to check it" : drop?.kind === "ok" ? drop.name : "Drop a part to check it";

  return (
    <div
      className={cx("h-drop", drag && "over")}
      onDragEnter={over}
      onDragOver={over}
      onDragLeave={(e) => {
        const next = e.relatedTarget as Node | null;
        if (next && e.currentTarget.contains(next)) return;
        setDrag(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        void take(e.dataTransfer?.files);
      }}
      data-testid="home-drop"
    >
      <b>{linking ? "Paste a share link" : title}</b>
      <span>STEP, STL or IGES · one file, or a .zip or .gz of it</span>
      {linking ? (
        <LinkForm
          compact
          onCancel={() => setLinking(false)}
          onSubmit={(url) => {
            setPendingLink(url);
            router.push(R.check);
          }}
        />
      ) : null}
      <FileTrustLine />
      {message ? (
        <span className={drop?.kind === "ok" ? "h-ok" : "h-msg"} role="status">
          {message}
        </span>
      ) : null}
      {linking ? null : <span className="h-acts">
        <label className="btn sm ink h-file">
          Choose file
          <input
            type="file"
            accept={CAD_UPLOAD_ACCEPT}
            aria-label="Choose a CAD file to check"
            onChange={(e) => {
              const files = e.target.files;
              void take(files);
              e.target.value = "";
            }}
          />
        </label>
        {linkOn ? (
          <button className="btn sm" type="button" onClick={() => setLinking(true)}>
            Paste a link
          </button>
        ) : null}
        {drop?.kind === "ok" ? (
          <Link className="btn sm" href={R.check}>
            Open
          </Link>
        ) : null}
        {review ? (
          <button className="btn sm" type="button" onClick={review}>
            Review batch
          </button>
        ) : null}
      </span>}
    </div>
  );
}
