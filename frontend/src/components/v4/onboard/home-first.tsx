"use client";

/**
 * N5: Home before any part, and just after.
 *
 * First visit: upload a file or make a part in Design Studio, with the
 * six optional setup steps on the right.
 *
 * Back with a part or two: "Pick up where you left off" names the next step
 * that makes the answers about this shop (add machines, re-check, your labor
 * rate), with the recent records and the ways to start another part. The setup sheet
 * stays until every step is done or it's dismissed; then Home is the usual one.
 */
import * as React from "react";
import { CAD_UPLOAD_ACCEPT } from "@/lib/cad-file";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { fetchCostDecision, type CostDecisionDetail } from "@/lib/api";
import { useAuth } from "@/components/ui/auth-provider";
import { setPendingFile } from "../pending-file";
import { R } from "../routes";
import { CAD_LIMIT } from "@/lib/upload-limit";
import { FileTrustLine } from "../trust/file-line";
import { UploadAccessNotice, useShell } from "../shell";
import { accessNotice, allowanceNote } from "../upload-access";
import { BatchEntryButton, BatchEntryRow, batchEntryNote, useBatchAccess, useHandOffBatch } from "../many/catalog-entry";
import { cx } from "../ui";
import { Frame, Column, Head } from "../home/frame";
import { PartialAlert, Skeleton } from "../home/states";
import { PartThumb } from "../home/thumb";
import { classifyDrop } from "../home/drop";
import { priorStatus } from "../records/standing";
import { recentRows, yoursOf, type HomeInput } from "../home/home-derive";
import * as api from "../home/data";
import { allowanceLines, firstSteps, homeMode, materialWord, ranOnMachines, resumeCard, type FirstStep, type HomeMode } from "./first-run";
import { readSetupDismissed, writeSetupDismissed } from "./state";
import "../home/home.css";
import "./onboard.css";

/** Home's first-run mode for the signed-in person (N5), from Home's own loaded data, and a way to dismiss it. */
export function useFirstHomeMode(input: HomeInput): { mode: HomeMode; dismiss?: () => void } {
  const { user } = useAuth();
  const uid = user?.id ?? null;
  const [dismissed, setDismissed] = React.useState<boolean | null>(null);
  React.useEffect(() => {
    setDismissed(readSetupDismissed(uid));
  }, [uid]);
  const dismiss = React.useCallback(() => {
    if (uid == null) return;
    writeSetupDismissed(uid, true);
    setDismissed(true);
  }, [uid]);
  const mode: HomeMode = dismissed == null ? (input.records == null ? "loading" : input.records.length === 0 ? "first" : "loading") : homeMode({ records: input.records?.length ?? null, parts: input.partsTotal, dismissed });
  return { mode, dismiss: uid != null ? dismiss : undefined };
}

type Extra = { org: string | null; members: number | null; inProgram: number | null; latest: CostDecisionDetail | null; latestFailed: boolean };

function useExtra(input: HomeInput, mode: HomeMode) {
  const [x, setX] = React.useState<Extra>({ org: null, members: null, inProgram: null, latest: null, latestFailed: false });
  const [membersFailed, setMembersFailed] = React.useState(false);
  const newest = input.records?.[0]?.id ?? null;
  React.useEffect(() => {
    let live = true;
    api.org().then((o) => live && setX((c) => ({ ...c, org: o.name })), () => undefined);
    api.members().then(
      (m) => live && setX((c) => ({ ...c, members: m.filter((r) => r.is_active).length })),
      () => live && setMembersFailed(true),
    );
    // Same cached read as Home's programs line: parts in a program.
    api.portfolio().then((p) => live && setX((c) => ({ ...c, inProgram: api.programFacts(p).inProgram })), () => undefined);
    return () => {
      live = false;
    };
  }, []);
  React.useEffect(() => {
    if (mode !== "back" || !newest) return;
    let live = true;
    fetchCostDecision(newest).then(
      (d) => live && setX((c) => ({ ...c, latest: d, latestFailed: false })),
      () => live && setX((c) => ({ ...c, latestFailed: true })),
    );
    return () => {
      live = false;
    };
  }, [mode, newest]);
  return { ...x, membersFailed };
}

export function FirstHome({
  mode,
  input,
  failed,
  pending,
  retry,
  openGuide,
  overlay,
  onDismiss,
}: {
  mode: "first" | "back";
  input: HomeInput;
  failed: Set<string>;
  pending: Set<string>;
  retry: () => void;
  openGuide: () => void;
  overlay: React.ReactNode;
  onDismiss?: () => void;
}) {
  const { usage, pickFile, uploadAccess, checkBlocked } = useShell();
  const headRef = React.useRef<HTMLDivElement>(null);
  const x = useExtra(input, mode);

  const latest = x.latest;
  const current = latest ?? input.records?.[0];
  const previous = current && priorStatus(current);
  const cost = previous ? null : latest?.result ?? null;
  const key = latest?.mesh_hash ?? input.records?.[0]?.mesh_hash ?? null;
  const file = latest?.filename ?? input.records?.[0]?.filename ?? null;
  const partHref = key ? R.part(key) : R.parts;
  const addHref = key ? `${R.part(key)}?shop=add` : `${R.shop}?add=1`;
  const onMachines = ranOnMachines(cost);
  const nMachines = input.machines ? input.machines.reduce((n, m) => n + (m.count ?? 1), 0) : null;
  const labor = cost?.assumptions?.find((a) => a.name === "labor_rate")?.value ?? null;

  const steps = firstSteps({
    records: input.records?.length ?? null,
    parts: input.partsTotal,
    part: file && key ? { file, material: cost ? materialWord(cost.material_class) : null, onMachines, href: partHref } : null,
    machines: input.machines,
    rates: input.rates,
    yours: yoursOf(input.posture),
    labor,
    programs: input.programs != null ? { programs: input.programs, notIn: input.partsTotal != null && x.inProgram != null ? Math.max(0, input.partsTotal - x.inProgram) : null } : null,
    actuals: input.actuals,
    members: x.members,
    failed: { records: failed.has("records"), machines: failed.has("machines"), rates: failed.has("rates"), programs: failed.has("portfolio"), actuals: failed.has("actuals"), members: x.membersFailed },
    hrefs: { check: R.check, shop: R.shop, rates: R.rates, programs: R.programs, actuals: R.actuals, team: R.org, addMachines: addHref },
  });
  const done = steps.filter((s) => s.tone === "done").length;
  const checkedAt = latest?.created_at ? Date.parse(latest.created_at) : NaN;
  const addedAfter = input.machines && Number.isFinite(checkedAt) ? input.machines.some((m) => !!m.created_at && Date.parse(m.created_at) > checkedAt) : null;
  const resume = mode === "back" && file && key ? resumeCard({ file, partHref, previous: previous && current ? { status: previous, href: R.record(current.id) } : undefined, cost, machines: nMachines, onMachines, addedAfter, hrefs: { addMachines: addHref, rates: R.rates, recheck: `${partHref}?lens=shop` } }) : null;

  const left = usage ? (usage.unlimited ? null : usage.remaining) : null;
  const checksFact = checkBlocked || !usage ? null : usage.unlimited ? "Pilot plan · checks aren’t counted" : `${usage.remaining} ${usage.plan === "pro" ? "Pro" : "free"} ${usage.remaining === 1 ? "check" : "checks"}${mode === "back" ? " left" : ""}`;
  const batchAccess = useBatchAccess();
  const catalog = batchAccess.kind === "free" ? batchAccess.usage : null;
  const lines = allowanceLines({
    checksLeft: !usage || usage.unlimited ? null : usage.remaining,
    plan: usage?.plan ?? null,
    phoneFirst: usage?.phone_verification_required === true,
    catalog: catalog ? { cap: catalog.cap, left: catalog.remaining, started: (catalog.used ?? 0) + (catalog.reserved ?? 0) > 0 } : null,
  });
  // The catalog run's parts are a separate allowance; Home says both, side by side.
  const catalogFact = !checkBlocked && catalog?.cap != null ? `${catalog.remaining ?? catalog.cap} free catalog ${catalog.remaining === 1 ? "part" : "parts"}${mode === "back" ? " left" : ""}` : null;
  const facts = (mode === "first" ? [x.org, checksFact] : [
    x.org,
    mode === "back" && input.partsTotal != null ? `${input.partsTotal} ${input.partsTotal === 1 ? "part" : "parts"}` : null,
    mode === "back" && input.records ? `${input.records.length}${input.recordsMore ? "+" : ""} ${input.records.length === 1 ? "record" : "records"}` : null,
    checksFact,
    catalogFact,
    nMachines == null ? null : nMachines ? `${nMachines} ${nMachines === 1 ? "machine" : "machines"}` : "No machines",
    input.rates ? `Rates: ${input.rates.using_governed ? "your rate card" : "Default v0, typical"}` : null,
  ]).filter((f): f is string => Boolean(f));

  const missing = [...failed].filter((s) => ["records", "parts", "machines", "rates"].includes(s));
  const foot = mode === "first" ? "All optional. Without them, answers use typical machines and rates and say so." : nMachines ? "Picks up here each visit until every step is done or dismissed." : "Skipped steps wait here. Nothing re-checks until you ask.";
  const recent = recentRows(input.records, new Date(), 3);

  return (
    <Frame label="Home">
      <Head ref={headRef}>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
          <div style={{ minWidth: 0 }}>
            <h1 className="ptitle">{checkBlocked ? "Review saved parts" : mode === "first" ? "Check your first part" : "Home"}</h1>
            <p className="pmeta" style={{ marginTop: 6 }}>
              {facts.map((f, i) => (
                <span key={i}>{f}</span>
              ))}
            </p>
          </div>
          {!checkBlocked && (
            <button type="button" className="btn ghost sm" onClick={openGuide}>
              Quick guide
            </button>
          )}
        </div>
      </Head>
      <Column head={headRef}>
        {missing.length ? (
          <section className="panel" aria-label="Some data didn't load">
            <PartialAlert missing={missing.map((m) => (m === "portfolio" ? "programs" : m))} rest={pending.size === 0 ? "Everything else on Home is complete." : undefined} onRetry={retry} />
          </section>
        ) : null}
        {mode === "first" ? (
          <div className="swap nb-first">
            <div className="nb-ways">
              <OwnPartWay lines={lines} />
              <section className="nb-way" aria-labelledby="nb-w3">
                <div className="pic">
                  <StudioArt />
                </div>
                <h2 id="nb-w3">Don’t have a file yet?</h2>
                <p>Draw a plate, bracket or enclosure in Design Studio.</p>
                <small>{checkBlocked ? "Export your design as a STEP file." : "Export it as STEP or use one check to review it."}</small>
                <span className="acts">
                  <Link className="btn" href={R.studio}>
                    Open Design Studio
                  </Link>
                </span>
              </section>
            </div>
          </div>
        ) : (
          <div className="swap nb-first">
            <section className="panel" aria-labelledby="nb-resume-t">
              <div className="ph">
                <h2 id="nb-resume-t">Pick up where you left off</h2>
                <span>{recent[0] ? `Last check ${recent[0].time}` : ""}</span>
              </div>
              {resume ? (
                <div className="nb-resume">
                  <PartThumb size={120} glyph={52} />
                  <div className="t">
                    <span className="k">{resume.k}</span>
                    <b>{resume.title}</b>
                    <p>{resume.text}</p>
                    <span className="pmeta">{resume.meta}</span>
                  </div>
                  <span className="acts">
                    <Link className="btn ink" href={resume.go.href}>
                      {resume.go.label}
                    </Link>
                    <Link className="btn ghost sm" href={resume.alt.href}>
                      {resume.alt.label}
                    </Link>
                  </span>
                </div>
              ) : x.latestFailed ? (
                <div className="nb-resume one">
                  <span className="t">
                    <b>{file}</b>
                    <p>The newest record didn’t load, so the next step isn’t known yet.</p>
                  </span>
                  <span className="acts">
                    <Link className="btn ink" href={partHref}>
                      Open the part
                    </Link>
                  </span>
                </div>
              ) : (
                <Skeleton rows={3} label="Loading where you left off" />
              )}
            </section>
            <section className="panel" aria-labelledby="nb-recent-t">
              <div className="ph">
                <h2 id="nb-recent-t">Recent records</h2>
                <span>
                  <Link href={R.records}>All {input.records?.length ?? 0}{input.recordsMore ? "+" : ""}</Link>
                </span>
              </div>
              <div style={{ padding: "0 6px 8px" }} role="list" aria-label="Recent records">
                {recent.map((r) => (
                  <div role="listitem" key={r.id}>
                    <Link className="h-rr" href={r.href}>
                      <span style={{ minWidth: 0 }}>
                        <b>{r.file}</b>
                        <small>{r.sub}</small>
                      </span>
                      <span className="h-t">{r.time}</span>
                    </Link>
                  </div>
                ))}
              </div>
            </section>
            {checkBlocked ? <OwnPartWay lines={lines} /> : (
              <section className="panel" aria-labelledby="nb-start-t">
                <div className="ph">
                  <h2 id="nb-start-t">Check another part</h2>
                  <span>{left != null ? `${left} ${usage?.plan === "pro" ? "Pro" : "free"} ${left === 1 ? "check" : "checks"} left` : ""}</span>
                </div>
                <div className="nb-alt3">
                  {accessNotice[uploadAccess] ? <div><UploadAccessNotice /></div> : (
                    <button type="button" onClick={pickFile}>
                      <span>
                        Your own part<small>{uploadAccess === "phone" ? "Verify your phone before choosing a file." : "STEP, STL or IGES · uploads and checks on selection"}</small>
                      </span>
                      <i aria-hidden="true">→</i>
                    </button>
                  )}
                  <Link href={R.studio}>
                    <span>
                      A simple part<small>Design Studio</small>
                    </span>
                    <i aria-hidden="true">→</i>
                  </Link>
                  <BatchEntryRow />
                </div>
              </section>
            )}
          </div>
        )}
      </Column>
      {checkBlocked ? (
        <aside className="sheet nb-setup" aria-label="Workspace access" style={{ bottom: 20 }}>
          <div className="top">
            <h2 className="stitle">Shared with you</h2>
            <p className="smeta">You can read results and review earlier estimates in this organization.</p>
          </div>
          <div className="scroll">
            <div className="nb-alt3">
              <Link href={R.records}>Cost records</Link>
              <Link href={R.data}>Your files and data</Link>
            </div>
          </div>
        </aside>
      ) : (
        <SetupSheet steps={steps} done={done} foot={foot} onDismiss={mode === "back" ? onDismiss : undefined} />
      )}
      {overlay}
    </Frame>
  );
}

const ROW: Record<FirstStep["tone"], string> = { done: "row done", part: "row part", warn: "row", unk: "row", lock: "row lock", bad: "row bad" };
const CHIP: Record<FirstStep["tone"], string> = { done: "chip c-ok", part: "chip c-warn", warn: "chip c-warn", unk: "chip c-unk", lock: "chip c-unk", bad: "chip c-bad" };

function SetupSheet({ steps, done, foot, onDismiss }: { steps: FirstStep[]; done: number; foot: string; onDismiss?: () => void }) {
  return (
    <aside className="sheet nb-setup" aria-label="Setup" style={{ bottom: 20 }}>
      <div className="top">
        <h2 className="stitle">Setup</h2>
        <p className="smeta">{done} of 6 done · optional</p>
        <div className="prog6" role="img" aria-label={`${done} of 6 setup steps done`}>
          {steps.map((s) => (
            <i key={s.key} className={s.tone === "done" ? "on" : s.tone === "part" ? "half" : ""} />
          ))}
        </div>
      </div>
      <div className="scroll">
        <ol className="steps">
          {steps.map((s, i) => (
            <li key={s.key} className={cx(ROW[s.tone], s.next && "next")}>
              <span className="n" aria-hidden="true">
                {s.tone === "done" ? "✓" : i + 1}
              </span>
              <span className="t">
                <span className="h">
                  <b>
                    {s.title}
                    {s.tone === "done" ? <span className="nb-sr"> (done)</span> : null}
                  </b>
                  <span className={CHIP[s.tone]}>
                    <i />
                    {s.chip}
                  </span>
                </span>
                <span>{s.detail}</span>
                {s.go ? (
                  <Link className={cx("btn sm gobtn", s.next && "ink")} href={s.go.href} aria-label={`${s.go.label}: ${s.title}`}>
                    {s.go.label}
                  </Link>
                ) : null}
              </span>
            </li>
          ))}
        </ol>
        <p className="nb-sfoot">{foot}</p>
        {onDismiss ? (
          <p className="nb-sfoot">
            <button className="h-link" type="button" onClick={onDismiss}>
              Dismiss setup
            </button>{" "}
            and show the usual Home. Search › Set up your organization opens it again.
          </p>
        ) : null}
      </div>
    </aside>
  );
}


/** "Your own part": drop or choose one file; it checks right away and opens on its own page. */
function OwnPartWay({ lines }: { lines: { drop: string; uses: string; batch: string | null } }) {
  const router = useRouter();
  const [drag, setDrag] = React.useState(false);
  const [msg, setMsg] = React.useState<{ kind: "bad" | "many" | "ok"; text: string } | null>(null);
  const [many, setMany] = React.useState<File[]>([]);
  const handOff = useHandOffBatch();
  const batch = useBatchAccess();
  const { uploadAccess, checkBlocked, usage } = useShell();
  const take = async (files: FileList | null | undefined) => {
    setDrag(false);
    if (!files || !files.length) return;
    if (files.length > 1) {
      setMany(Array.from(files));
      return setMsg({ kind: "many", text: `${files.length} files dropped. Check them together as a batch.` });
    }
    const f = files[0];
    const kind = await classifyDrop(f);
    if (typeof kind === "object") return setMsg({ kind: "bad", text: kind.error });
    if (kind === "parts") {
      setMany([f]);
      return setMsg({ kind: "many", text: `${f.name} has several parts. Check them together as a batch.` });
    }
    setMsg({ kind: "ok", text: `${f.name} · checking now` });
    setPendingFile(f);
    router.push(R.check);
  };
  const over = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (!drag) setDrag(true);
  };
  if (accessNotice[uploadAccess]) return (
    <section className="nb-way" aria-labelledby="nb-w1">
      <h2 id="nb-w1">Upload a 3D model</h2>
      <UploadAccessNotice />
    </section>
  );
  if (checkBlocked || uploadAccess === "phone") return (
    <section className="nb-way" aria-labelledby="nb-w1">
      <h2 id="nb-w1">{checkBlocked ? "Read-only access" : "Verify your phone"}</h2>
      <p style={{ overflowWrap: "anywhere" }}>{checkBlocked ?? lines.drop}</p>
      <span className="acts">
        {checkBlocked ? <Link className="btn ink" href={R.parts}>Open your parts</Link> :
          <Link className="btn ink" href={R.phone + "?next=" + encodeURIComponent(R.home)}>Verify phone</Link>}
      </span>
    </section>
  );
  return (
    <section
      className={cx("nb-way drop", drag && "over")}
      aria-labelledby="nb-w1"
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
      <div className="pic">
        <span className="nb-dropmsg">
          <span className="ico">
            <svg width="22" height="22" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M10 13V3.5M6 7.5l4-4 4 4M3.5 12.5v2.5a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5v-2.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <span>{drag ? "Drop to check it" : lines.drop}</span>
          {msg ? (
            <span className={msg.kind === "ok" ? "nb-ok" : "nb-msg"} role={msg.kind === "bad" ? "alert" : "status"}>
              {msg.text}
              {msg.kind === "many" ? (
                <>
                  {" "}
                  <button className="h-link" type="button" onClick={() => handOff(many)}>
                    Check {many.length} as a batch
                  </button>
                </>
              ) : null}
            </span>
          ) : null}
        </span>
      </div>
      <h2 id="nb-w1">Upload a 3D model</h2>
      <p>STEP, STL or IGES · {CAD_LIMIT}</p>
      <small>{allowanceNote(usage) ?? lines.uses}</small>
      <FileTrustLine style={{ margin: "4px 0 0", textAlign: "inherit" }} />
      <span className="acts">
        <label className="btn ink nb-file">
          Choose file
          <input
            type="file"
            accept={CAD_UPLOAD_ACCEPT}
            aria-label="Choose a CAD file to check"
            onChange={(e) => {
              void take(e.target.files);
              e.target.value = "";
            }}
          />
        </label>
        <BatchEntryButton />
      </span>
      <small className="nb-batch">{lines.batch ?? `Batch: ${batchEntryNote(batch)}`}</small>
    </section>
  );
}

/** An open enclosure, the kind Design Studio draws, in the same flat style. */
function StudioArt() {
  return (
    <svg viewBox="0 0 300 220" role="img" aria-label="An open enclosure, a part Design Studio can draw">
      <polygon points="40,120 150,175 150,205 40,150" fill="#DADDE2" stroke="#8E949C" strokeWidth="1" strokeLinejoin="round" />
      <polygon points="150,175 260,120 260,150 150,205" fill="#C9CDD3" stroke="#8E949C" strokeWidth="1" strokeLinejoin="round" />
      <polygon points="40,120 150,65 260,120 150,175" fill="#F4F5F7" stroke="#8E949C" strokeWidth="1" strokeLinejoin="round" />
      <polygon points="62,120 150,76 238,120 150,164" fill="#E6E8EB" stroke="#A9AEB5" strokeWidth="1" strokeLinejoin="round" />
      <polygon points="62,120 150,164 150,150 76,113" fill="#D3D6DB" stroke="none" />
      <circle cx="96" cy="133" r="4" fill="#fff" stroke="#8E949C" />
      <circle cx="204" cy="133" r="4" fill="#fff" stroke="#8E949C" />
    </svg>
  );
}
