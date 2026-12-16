"use client";

/**
 * A big file's check on the check page: the upload (with what's sent, and that
 * it resumes), or a share link's fetch on the server, then the worker's
 * stages, from the real state (stored-check.ts).
 * Hands over to the part's page when it's done. Leaving keeps it going: the
 * work bar shows it on every page.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CAD_UPLOAD_ACCEPT } from "@/lib/cad-file";
import { sizeText } from "@/lib/upload-limit";
import { R } from "../routes";
import { cx } from "../ui";
import { MATERIALS, PRICE_BASIS_NOTE } from "../onboard/first-run";
import { importingLabel, markStoredOpened, retryStoredCheck, setStoredMaterial, stageWord, useStoredCheck } from "./stored-check";
import { WAITING_FOR_ROOM_ON_CHECKER, overallFraction, storedSteps } from "./stored-check-model";
import { canPickStoredMaterial } from "./material-choice";
import { Banner } from "../moments";
import { linkNameProblem } from "@/lib/link-import";
import "../onboard/onboard.css";
import "./stored-check.css";

const MATERIAL: Record<string, string> = Object.fromEntries(MATERIALS);
const CHOICES: [string | undefined, string][] = [[undefined, "Automatic"], ...MATERIALS];

/** "What will it be made of?" while the file uploads: the check prices in the answer. */
function StoredMaterial({ id, current, open }: { id: number; current?: string; open: boolean }) {
  const material = current ? (MATERIAL[current] ?? current).toLowerCase() : null;
  const group = React.useRef<HTMLSpanElement>(null);
  const move = (event: React.KeyboardEvent, i: number) => {
    const delta = ["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : ["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : 0;
    if (!delta) return;
    event.preventDefault();
    const next = (i + delta + CHOICES.length) % CHOICES.length;
    setStoredMaterial(id, CHOICES[next][0]);
    group.current?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
  };
  return (
    <div className={cx("nb-ask", current && "set")} role="group" aria-labelledby={`sc-mat-${id}`}>
      <div className="q">
        <b id={`sc-mat-${id}`}>What will it be made of?</b>
        <span aria-live="polite">{material ? `Pricing in ${material}` : "Automatic material selection"}</span>
      </div>
      <span className="seg" role="radiogroup" aria-label="Material class" ref={group}>
        {CHOICES.map(([k, label], i) => (
          <button key={label} type="button" role="radio" className={cx(current === k && "on")} aria-checked={current === k}
            tabIndex={current === k ? 0 : -1} disabled={!open} onClick={() => setStoredMaterial(id, k)} onKeyDown={(event) => move(event, i)}>
            {label}
          </button>
        ))}
      </span>
      <p>{open ? "Choose a material before the upload finishes, or let ScaleCAD use the file’s material or an estimate." : "You can change the material by rechecking the part."}</p>
    </div>
  );
}

export function StoredCheckView({ id, onPick, onRetried }: { id: number; onPick: (f: File) => void; onRetried: (id: number) => void }) {
  const router = useRouter();
  const c = useStoredCheck(id);
  const input = React.useRef<HTMLInputElement>(null);
  const [rename, setRename] = React.useState("");

  const priceHref = c?.answer?.priceHref;
  React.useEffect(() => {
    if (priceHref) {
      markStoredOpened(id);
      router.replace(priceHref);
    }
  }, [priceHref, id, router]);

  // Closing the tab mid-upload loses the browser's half: ask first.
  const uploading = c?.phase === "hashing" || c?.phase === "uploading" || c?.phase === "finishing";
  React.useEffect(() => {
    if (!uploading) return;
    const onBefore = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBefore);
    return () => window.removeEventListener("beforeunload", onBefore);
  }, [uploading]);

  if (!c) return null;
  const steps = storedSteps({ ...c, priceSaved: !!priceHref });
  const unpriced = c.phase === "done" && !priceHref;
  const frac = overallFraction(c);
  const failed = c.phase === "failed";
  const unconfirmed = !!c.failure?.unconfirmed;
  const name = c.partName ?? c.name;
  const fetching = !c.waitingForRoom && !!c.linkLabel && (c.phase === "starting" || c.phase === "queued" || c.phase === "fetching");
  const title = unconfirmed ? "Check not confirmed" : failed ? "Not checked" : unpriced ? "Measured without a price" : c.phase === "done" ? "Checked" : uploading ? `Uploading ${name}` : fetching ? importingLabel(c) : `Checking ${name}`;
  const manyParts = c.failure?.code === "ARCHIVE_MANY_PARTS";
  // The link's file wasn't named as a CAD file: name it here and fetch it again.
  const needsName = failed && !!c.link && c.failure?.code === "LINK_UNKNOWN_TYPE";
  const renameProblem = rename.trim() ? linkNameProblem(rename) : null;
  const retry = (filename?: string) => {
    const next = retryStoredCheck(id, undefined, filename);
    if (next != null) onRetried(next);
  };

  return (
    <main className="world pv" aria-label={title}>
      <section className="stage sc-stage" aria-label={title}>
        <div className="floor" />
        <div className="pagehead">
          <h1 className="ptitle" style={{ overflowWrap: "anywhere" }}>
            {title}
          </h1>
          <p className="pmeta">
            <span style={{ overflowWrap: "anywhere" }}>{c.name}</span>
            {c.size ? <span>{sizeText(c.size)}</span> : null}
            {c.linkLabel ? <span>From {c.linkLabel}</span> : null}
            {c.materialClass ? <span>{MATERIAL[c.materialClass] ?? c.materialClass}</span> : null}
            <span>Server check</span>
          </p>
        </div>

        <div className={cx("sc-card", failed && "bad")} role="group" aria-label="Upload and check">
          <span className="sc-file" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 20 20" fill="none">
              <path d="M5 2.5h6.5L15 6v11.5H5z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
              <path d="M11.5 2.5V6H15" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
            </svg>
          </span>
          <b className="sc-name">{name}</b>
          {failed ? (
            <div className="sc-fail" role="alert">
              <b>{c.failure?.title ?? "The check didn’t finish"}</b>
              <span>{c.failure?.detail}</span>
              {needsName ? (
                <form
                  className="sc-rename"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (rename.trim() && !renameProblem) retry(rename.trim());
                  }}
                >
                  <label>
                    <span>File name</span>
                    <input value={rename} onChange={(e) => setRename(e.target.value)} placeholder="bracket.step" spellCheck={false} autoComplete="off" aria-invalid={!!renameProblem} />
                  </label>
                  <button className="btn ink sm" type="submit" disabled={!rename.trim() || !!renameProblem}>
                    Fetch it again
                  </button>
                  {renameProblem ? <em role="alert">{renameProblem}</em> : null}
                </form>
              ) : null}
            </div>
          ) : unpriced ? (
            <div className="sc-fail" role="alert">
              <b>{c.answer?.detail ?? "No confirmed price record"}</b>
              <span>{c.geometryInvalid || "Any earlier price for this part belongs to a different check."}</span>
            </div>
          ) : (
            <>
              <div className="sc-bar" role="progressbar" aria-label={title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={frac == null ? undefined : Math.round(frac * 100)}>
                <i style={{ transform: `scaleX(${Math.max(0.02, frac ?? 0.02)})` }} />
              </div>
              {c.waitingForRoom && !uploading ? (
                // Waiting for room on the worker: the same calm notice as a busy check, not "sizing" or an error.
                <Banner tone="info" spin name="busy" className="sc-room" title={WAITING_FOR_ROOM_ON_CHECKER} meta="The worker is checking other parts first. Your file is kept on the server; nothing to do here." />
              ) : (
                <span className="sc-line num">
                  {uploading ? `${sizeText(c.sent)} of ${sizeText(c.size)}` : stageWord(c.phase, c.linkLabel)}
                  {c.phase === "done" && c.geometryInvalid ? " · not a closed solid" : null}
                </span>
              )}
              <span className="sc-note">
                {uploading
                  ? "Keep this tab open while it uploads. To resume, choose the same file in this workspace. ScaleCAD checks what arrived and sends only the missing parts."
                  : fetching
                    ? `The server fetches the file from ${c.linkLabel}; nothing downloads to this browser. You can leave this page: the bar at the foot of every page shows it, and opens the part when it’s ready.`
                    : "You can leave this page. The check runs on the server; the bar at the foot of every page shows it, and opens the part when it’s ready."}
              </span>
            </>
          )}
          <span className="sc-acts">
            {unconfirmed && <Link className="btn ink sm" href={R.records}>Open Records</Link>}
            {failed && c.failure?.retry && (c.file || c.link) ? (
              <button className="btn ink sm" type="button" onClick={() => retry()}>
                Try again
              </button>
            ) : null}
            {manyParts ? (
              <Link className="btn ink sm" href={`${R.many}?new=1`}>
                Check them as a catalog run
              </Link>
            ) : null}
            {priceHref ? (
              <Link className="btn ink sm" href={priceHref} onNavigate={() => markStoredOpened(id)}>
                Open result
              </Link>
            ) : unpriced && c.answer?.analysisHref ? (
              <Link className="btn ink sm" href={c.answer.analysisHref} onNavigate={() => markStoredOpened(id)}>
                Open measurements
              </Link>
            ) : null}
            {failed || c.phase === "done" ? (
              <button className="btn sm" type="button" onClick={() => input.current?.click()}>
                {unconfirmed ? "Choose a file" : "Choose another file"}
              </button>
            ) : null}
          </span>
          <input
            ref={input}
            type="file"
            accept={CAD_UPLOAD_ACCEPT}
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) onPick(f);
            }}
          />
        </div>

        {!unconfirmed && <section className="prog sc-prog" role="status" aria-live="polite" aria-labelledby="sc-title">
          <div className="hd">
            <div style={{ minWidth: 0 }}>
              <h2 className="stitle" id="sc-title">
                {failed ? "Stopped" : c.phase === "done" ? "Checked" : "Checking"}
              </h2>
              <p className="pmeta" style={{ marginTop: 4 }}>
                <span style={{ overflowWrap: "anywhere" }}>{name}</span>
                {c.partBytes && c.partBytes !== c.size ? <span>{sizeText(c.partBytes)} unpacked</span> : null}
              </p>
            </div>
          </div>
          <ol className="steps">
            {steps.map((s) => (
              <li key={s.key} className={`st ${s.state}`}>
                <span className="m" aria-hidden="true">
                  {s.state === "done" ? "✓" : s.state === "bad" ? "✕" : ""}
                </span>
                <span>
                  <b>{s.t}</b>
                  <span>
                    <span className="sr">{s.state === "done" ? "Done: " : s.state === "now" ? "In progress: " : s.state === "bad" ? "Failed: " : s.state === "skip" ? "Skipped: " : "Waiting: "}</span>
                    {s.d}
                  </span>
                </span>
              </li>
            ))}
          </ol>
          {steps.some((x) => x.tech) ? (
            <details className="sc-tech">
              <summary>Details</summary>
              <ul>
                {steps.filter((x) => x.tech).map((x) => (
                  <li key={x.key}>{x.tech}</li>
                ))}
              </ul>
            </details>
          ) : null}
          {!failed && (c.file || c.link) && <StoredMaterial id={id} current={c.materialClass} open={!!c.file && canPickStoredMaterial(c.phase)} />}
          <div className="ft">
            <span>{failed ? (c.failure?.code === "CHECK_TOO_LARGE" || c.failure?.code?.startsWith("LINK_") || !c.checkId ? "Nothing was charged." : "Nothing after this step ran.") : PRICE_BASIS_NOTE}</span>
          </div>
        </section>}
      </section>
    </main>
  );
}
