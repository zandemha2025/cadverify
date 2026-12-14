"use client";

/** O1: check a part. Drop or choose a file, or paste a share link. */
import * as React from "react";
import Link from "next/link";
import { listMachines } from "@/lib/verify/machine-api";
import { effectiveRateCard } from "@/lib/verify/rate-api";
import { fetchCostDecisions } from "@/lib/api";
import { CAD_UPLOAD_ACCEPT } from "@/lib/cad-file";
import { R } from "../routes";
import { cx } from "../ui";
import { UploadAccessNotice, useShell } from "../shell";
import { accessNotice, reviewAllowance } from "../upload-access";
import { classifyFiles, type HomeChoice } from "../home/part-choice";
import { useBatchAccess, useHandOffBatch } from "../many/catalog-entry";
import { batchPrompt, canStartBatch } from "../many/catalog-model";
import { FileTrustLine } from "../trust/file-line";
import { CAD_LIMIT, sizeText } from "@/lib/upload-limit";
import { cadChoiceIssue } from "@/lib/cad-choice";
import { contextLine, type CheckContext } from "./check-context";
import { LENSES } from "./ctx";
import { LinkForm, useLinkImportEnabled } from "./link-field";
import "./start.css";

const TOOLS: [string, [string, string, string?][]][] = [
  ["Parts", [["Your parts", R.parts], ["Cost records", R.records], ["DFM checks", R.analyses], ["Compare records", R.compare], ["RFQ packages", R.packages], ["Programs", R.programs]]],
  ["Machine fit", [["Machine fit, across parts", R.triage], ["Batch runs", R.many, "Pilot"], ["Import from SAP", R.imports, "read only"], ["Import from Windchill", R.imports, "read only"]]],
  ["Your shop", [["Machines and printers", R.shop], ["Rates", R.rates], ["Changes to review", R.changes], ["Actual costs", R.actuals]]],
  ["Design tools", [["Design Studio", R.studio], ["Fit in assembly", R.fit], ["Photo to 3D", R.photo, "Pilot"]]],
  ["Account", [["Organization", R.org], ["Security and sign-in", R.security], ["API and docs", R.api], ["Integrations", R.imports], ["Plan and billing", R.billing], ["Notifications", R.notifications]]],
];

function ReviewChoice({
  file, checkingSize, sizeRefusal, onCheck, onClear,
}: {
  file: File;
  checkingSize?: boolean;
  sizeRefusal?: { message: string; retry: boolean } | null;
  onCheck: () => void;
  onClear: () => void;
}) {
  const { organization, usage } = useShell();
  const batch = useBatchAccess();
  const handOff = useHandOffBatch();
  const issue = sizeRefusal?.message ?? cadChoiceIssue(file);
  const zip = /\.zip$/i.test(file.name);
  const inspect = zip && !issue && !checkingSize;
  const [archive, setArchive] = React.useState<{ file: File; choice: HomeChoice } | null>(null);
  React.useEffect(() => {
    if (!inspect) return;
    let current = true;
    void classifyFiles([file]).then(choice => {
      if (current) setArchive({ file, choice });
    });
    return () => { current = false; };
  }, [inspect, file]);
  const choice = inspect && archive?.file === file ? archive.choice : null;
  const reading = inspect && !choice;
  const many = choice?.kind === "many" ? choice : null;
  return (
    <>
      <span role={issue ? "alert" : "status"}>
        {issue ?? (checkingSize ? "Checking the size limit before upload…" :
          reading ? "Counting CAD files on this device…" :
          many ? batchPrompt(batch, many.files.length, many.parts) :
          <>
            {sizeText(file.size)} · Ready to check<br />{reviewAllowance(usage)}<br />
            “Check it” uploads {zip ? "the entire ZIP" : "this file"} to{" "}
            <bdi data-private className="ph-no-capture" style={{ overflowWrap: "anywhere" }}>{organization?.name || "your workspace"}</bdi>.
          </>)}
      </span>
      <span className="swap" style={{ display: "flex", gap: 8, marginTop: 6, flexWrap: "wrap", justifyContent: "center" }}>
        {many ? canStartBatch(batch) && (
          <button className="btn go" type="button" onClick={() => handOff(many.files)}>Review batch</button>
        ) : !reading && !checkingSize && (!issue || sizeRefusal?.retry) && (
          <button className="btn go" type="button" onClick={onCheck}>
            {sizeRefusal ? "Try again" : "Check it"}
          </button>
        )}
        <button className="btn" type="button" onClick={onClear}>Choose another</button>
      </span>
    </>
  );
}

export function StartScreen({
  file,
  checkingSize,
  sizeRefusal,
  onFile,
  onClear,
  onCheck,
  onLink,
  notice,
  carried,
}: {
  file: File | null;
  checkingSize?: boolean;
  sizeRefusal?: { message: string; retry: boolean } | null;
  onFile: (f: File) => void;
  onClear: () => void;
  onCheck: () => void;
  /** A pasted share link: the server fetches the file and checks it. */
  onLink?: (url: string) => void;
  notice?: React.ReactNode;
  /** What the cost breakdown's Check another part (or an old issue link) carried. */
  carried?: CheckContext;
}) {
  const { usage, checkBlocked, uploadAccess } = useShell();
  const [over, setOver] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const [machines, setMachines] = React.useState<number | null>(null);
  const [checked, setChecked] = React.useState<number | null>(null);
  const [rates, setRates] = React.useState<string | null>(null);
  const input = React.useRef<HTMLInputElement>(null);
  const linkOn = useLinkImportEnabled() && !!onLink;
  const [linking, setLinking] = React.useState(false);
  const [multiple, setMultiple] = React.useState(false);
  React.useEffect(() => {
    listMachines().then((p) => setMachines(p.machines.length)).catch(() => setMachines(null));
    fetchCostDecisions({ limit: 1 }).then((p) => setChecked(p.cost_decisions.length)).catch(() => setChecked(null));
    effectiveRateCard().then((c) => setRates(c.using_governed ? "Rates: your rate card" : "Rates: Default v0, typical")).catch(() => setRates(null));
  }, []);
  const checksLine = !usage ? null : usage.unlimited ? (
    <span>
      <b>Unlimited</b> checks · {usage.plan === "pilot" ? "pilot" : usage.plan}
    </span>
  ) : (
    <span>
      <b>{usage.remaining}</b> {usage.plan === "pro" ? `of ${usage.cap} Pro checks left` : "free checks"}
    </span>
  );
  const steps: [string, string, boolean | null, string | null][] = [
    ["First part", "A STEP, STL or IGES file.", checked == null ? null : checked > 0, null],
    ["Service conditions", "Rules out materials that won't survive heat, pressure or chemicals.", null, R.setup],
    ["Machines and printers", "Answers name the machine and use your rates.", machines == null ? null : machines > 0, R.shop],
    ["Actual costs", "A process’s range turns measured with 3 held-out jobs; recalibration needs 8.", null, R.actuals],
  ];
  const carriedLine = carried ? contextLine(carried) : null;
  const done = steps.filter((s) => s[2] === true).length;
  const nowIdx = steps.findIndex((s) => s[2] !== true);
  return (
    <main className="world pv start-part" aria-label="Check a part">
      <section className="stage" aria-label="Check a part">
        <div className="pagehead">
          <h1 className="ptitle">Check a part</h1>
          <p className="pmeta">
            {checksLine}
            {rates ? <span>{rates}</span> : null}
            {machines != null ? <span>{machines ? `${machines} machine${machines === 1 ? "" : "s"}` : "No machines yet"}</span> : null}
            {carriedLine ? <span className="carried">From the cost breakdown: {carriedLine}</span> : null}
          </p>
        </div>
        {notice ? <div className="start-notice">{notice}</div> : null}
        {accessNotice[uploadAccess] ? (
          <div className="plinth"><UploadAccessNotice /></div>
        ) : checkBlocked ? (
          // An org viewer: the org's parts and records are open, new checks are not.
          <div className="plinth" role="note" aria-label="Read-only access">
            <b>Read-only access</b>
            <span style={{ overflowWrap: "anywhere" }}>{checkBlocked}</span>
            <span className="swap" style={{ display: "flex", gap: 8, marginTop: 6, flexWrap: "wrap", justifyContent: "center" }}>
              <Link className="btn ink" href={R.parts}>
                Open your parts
              </Link>
              <Link className="btn" href={R.records}>
                Cost records
              </Link>
            </span>
          </div>
        ) : uploadAccess === "phone" ? (
          <div className="plinth">
            <b>Verify your phone before choosing a file.</b>
            <Link className="btn ink" href={R.phone + "?next=" + encodeURIComponent(R.check + (typeof window === "undefined" ? "" : window.location.search))}>Verify phone</Link>
          </div>
        ) : (
        <div
          className={cx("plinth", over && "over")}
          role="group"
          aria-label="Drop a CAD file here"
          onDragEnter={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragOver={(e) => e.preventDefault()}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            const many = e.dataTransfer.files.length > 1;
            setMultiple(many);
            if (many) { onClear(); return; }
            const f = e.dataTransfer?.files?.[0];
            if (f) onFile(f);
          }}
        >
          <span className="ico">
            <svg width="22" height="22" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M10 13V3.5M6 7.5l4-4 4 4M3.5 12.5v2.5a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5v-2.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <b aria-live="polite" dir="auto" style={{ overflowWrap: "anywhere", maxWidth: "100%" }}>{file ? file.name : over ? "Drop one file" : linking ? "Paste a share link" : "Drop a STEP, STL or IGES file"}</b>
          {!file && <span>STEP, STL or IGES · {CAD_LIMIT}<br />ZIP and GZ files are measured after upload.</span>}
          {file ? (
            <ReviewChoice file={file} checkingSize={checkingSize} sizeRefusal={sizeRefusal} onCheck={onCheck} onClear={onClear} />
          ) : linking && onLink ? (
            <LinkForm onSubmit={(url) => onLink(url)} onCancel={() => setLinking(false)} />
          ) : (
            <span style={{ display: "flex", gap: 8, marginTop: 6, flexWrap: "wrap", justifyContent: "center" }}>
              <button className="btn ink" type="button" onClick={() => input.current?.click()}>
                Choose a file
              </button>
              {linkOn ? (
                <button className="btn" type="button" onClick={() => setLinking(true)}>
                  Paste a link
                </button>
              ) : null}
            </span>
          )}
          {carried?.issue ? (
            <span className="carried-issue" role="note">
              <b>Issue link · {carried.issue}</b> Check the same file to open that problem on its part. The link doesn’t contain the file.
            </span>
          ) : null}
          {multiple && <span role="alert">Choose one file at a time or start a batch.</span>}
          <FileTrustLine />
          <input
            ref={input}
            type="file"
            accept={CAD_UPLOAD_ACCEPT}
            aria-label="Choose a CAD file to check"
            tabIndex={-1}
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) { setMultiple(false); onFile(f); }
            }}
          />
        </div>
        )}
      </section>
      <aside className="sheet" aria-label="Getting started">
        <div className="top">
          <h2 className="stitle">Setup</h2>
          <p className="smeta">{done} done · optional</p>
        </div>
        <div className="scroll">
          {steps.map(([t, d, isDone, href], i) => {
            const body = (
              <>
                <span className="n" aria-hidden="true">
                  {isDone ? "✓" : i + 1}
                </span>
                <span>
                  <b>
                    {t}
                    {isDone ? <span className="sr"> (done)</span> : null}
                  </b>
                  <span>{d}</span>
                </span>
              </>
            );
            const cls = cx("setup-step", isDone && "done", i === nowIdx && "now");
            return href ? (
              <Link key={t} className={cls} href={href}>
                {body}
              </Link>
            ) : (
              <div key={t} className={cls}>
                {body}
              </div>
            );
          })}
          <div style={{ height: 1, background: "var(--rule)", margin: "8px 12px" }} />
          <button className="tools-btn" type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            All tools <em>{TOOLS.reduce((n, [, l]) => n + l.length, 0)}</em>
            <span>{open ? "Hide" : "Show all"}</span>
          </button>
          {open ? (
            <div className="tg swap">
              {TOOLS.map(([h, links]) => (
                <React.Fragment key={h}>
                  <h3>{h}</h3>
                  {links.map(([label, href, note]) => (
                    <Link key={label} href={href}>
                      {label}
                      <em>{note ?? ""}</em>
                    </Link>
                  ))}
                </React.Fragment>
              ))}
            </div>
          ) : null}
        </div>
      </aside>
      <section className="start-answers" aria-label="The five views every part gets">
        <p>After the check</p>
        <dl>
          {LENSES.map(([k, title, detail]) => (
            <div key={k}><dt>{title}</dt><dd>{detail}</dd></div>
          ))}
        </dl>
      </section>
    </main>
  );
}
