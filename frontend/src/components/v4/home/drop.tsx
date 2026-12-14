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
import { cadChoiceIssue } from "@/lib/cad-choice";
import { setPendingFile, setPendingLink } from "../pending-file";
import { LinkForm, useLinkImportEnabled } from "../part/link-field";
import { CAD_UPLOAD_ACCEPT } from "@/lib/cad-file";
import { cx } from "../ui";
import { UploadAccessNotice, useShell } from "../shell";
import { accessNotice } from "../upload-access";
import { useHandOffBatch } from "../many/catalog-entry";
import { cadEntries, zipEntryNames } from "../many/catalog-zip";

type Dropped = { kind: "ok"; name: string } | { kind: "bad"; text: string } | { kind: "many"; files: File[]; parts?: number };

/** One dropped file: a single part to check, a ZIP of many parts (a catalog run), or not a part. */
export async function classifyDrop(f: File): Promise<"part" | "parts" | { error: string }> {
  const error = cadChoiceIssue(f);
  if (error) return { error };
  if (!/\.zip$/i.test(f.name)) return "part";
  // Only the ZIP's central directory is read (its last few KB).
  const names = await zipEntryNames(f).catch(() => null);
  return names && cadEntries(names).length > 1 ? "parts" : "part";
}

export function DropZone() {
  const router = useRouter();
  const [drag, setDrag] = React.useState(false);
  const [drop, setDrop] = React.useState<Dropped | null>(null);
  const handOff = useHandOffBatch();
  // An org viewer can't check new parts, so no link either (the shell's viewer line).
  const { checkBlocked, uploadAccess } = useShell();
  const linkOn = useLinkImportEnabled();
  const [linking, setLinking] = React.useState(false);

  const take = async (files: FileList | null | undefined) => {
    setDrag(false);
    if (!files || !files.length) return;
    if (files.length > 1) {
      setDrop({ kind: "many", files: Array.from(files) });
      return;
    }
    const f = files[0];
    const kind = await classifyDrop(f);
    if (typeof kind === "object") {
      setDrop({ kind: "bad", text: kind.error });
      return;
    }
    if (kind === "parts") {
      const names = await zipEntryNames(f).catch(() => null);
      setDrop({ kind: "many", files: [f], parts: names ? cadEntries(names).length : undefined });
      return;
    }
    setDrop({ kind: "ok", name: f.name });
    setPendingFile(f);
    router.push(R.check);
  };

  const over = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (!drag) setDrag(true);
  };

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
  const msg = !drop ? null : drop.kind === "ok" ? "Checking now" : drop.kind === "many" ? (drop.parts ? `${drop.files[0].name} has ${drop.parts} parts. Check them together as a batch.` : `${drop.files.length} files dropped. Check them together as a batch.`) : drop.text;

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
      {msg ? (
        <span className={drop?.kind === "ok" ? "h-ok" : "h-msg"} role="status">
          {msg}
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
        {drop?.kind === "many" ? (
          <button className="btn sm" type="button" onClick={() => handOff(drop.files)}>
            Check {drop.parts ?? drop.files.length} as a batch
          </button>
        ) : null}
      </span>}
    </div>
  );
}
