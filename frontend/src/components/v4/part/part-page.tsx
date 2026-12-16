"use client";

/**
 * /app/part/[key]: the part by its mesh hash. A check that just ran is shown from
 * memory (and keeps updating while it runs); otherwise the latest saved record,
 * its analysis and the part's context are loaded. 3D comes from the current
 * check, from the file the organization kept, or from dropping
 * the same file again. With no file in this browser, a re-check (another
 * material, your machines, your conditions) runs on the kept file
 * (POST /parts/{hash}/recheck): nothing to pick, no check used.
 */
import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { fetchRevisions, fetchSourceKept, linkRevision, loadPartMesh, loadSavedPart, recheckStored, RecheckError, type SavedPart } from "./api";
import type { RecheckOptions, ShopUpdate } from "./ctx";
import { recheckSummary } from "./recheck-words";
import { recheckMaterial } from "./material-choice";
import { setStoredRecheck } from "./recheck-state";
import { takeSavedAnswer, type AnswerArrival } from "./checked-record";
import { keptToastLine } from "./kept-job-model";
import { ownedProcessesFrom } from "@/lib/verify/machine-api";
import { invalidateSavedParts } from "../home/cache";
import { type CheckSession, markCheckOpened, recordSavedResult, previewFromFile, retryPreview, retryPrices, setPanel, startCheck, useSession, useSessionForKey } from "./store";
import { liveData, savedData } from "./data";
import { recordView, type RecordView } from "./record-view";
import { openingQty, qtyWord, quantitiesOf, withQuantity } from "./model";
import { urlSlot, type UrlSlot } from "./mesh-url";
import { revisionForSession, type Revisions } from "./revision-link";
import { PartView, showPartAnswer, type MeshSource } from "./part-view";
import { ProgressPanel } from "./progress";
import { busyView } from "./busy-state";
import { PartUrlSync } from "./url-sync";
import { openingRecord, openingView, type PartDestination } from "./url-state";
import { OutOfChecks } from "./blocked";
import { liveMesh } from "./check-page";
import { SampleFlow } from "../home/sample-result";
import { FirstRun } from "../onboard/first-run-overlay";
import { OrientPanel } from "../orient/panel";
import { matOf, orientationParam, recordOf } from "../orient/orient";
import { R } from "../routes";
import { PartUses, PriceAccess } from "../decisions/part-uses";
import { Failed, Loading } from "../ui";
import { isQuotaErrorMessage } from "@/lib/api-recovery";
import "./part.css";

const MATERIAL_WORD: Record<string, string> = { polymer: "plastic", aluminum: "aluminum", steel: "steel", stainless: "stainless steel", titanium: "titanium" };

// Mount inside PriceAccess. A pending or refused record has no answer to
// focus and must not count as an opened result.
function OpenedAnswer({ session, intent, onOpened }: { session: CheckSession | null; intent?: AnswerArrival; onOpened: () => void }) {
  React.useEffect(() => showPartAnswer(() => {
    if (session) recordSavedResult(session);
    else intent?.report();
    onOpened();
  }, intent?.isCurrent), [session, intent, onOpened]);
  return null;
}

export function PartPage({ partKey }: { partKey: string }) {
  // Back can restore a repriced URL with the server page cached before the recheck.
  // Read it before choosing a local upload. Later rechecks own the selection until we leave.
  const query = useSearchParams();
  const [initialRecordId] = React.useState(() => openingRecord(query));
  const [recordId, setRecordId] = React.useState(initialRecordId);
  // An explicit price or a recheck on this page takes precedence over another check of the same file.
  const [recheckId, setRecheckId] = React.useState<number | null>(null);
  const local = useSession(recheckId);
  const current = useSessionForKey(recordId === null && recheckId === null ? partKey : null);
  const session = local ?? current;
  const [loaded, setLoaded] = React.useState<{ record: string | null; part: SavedPart; retryAnswer: boolean } | null>(null);
  const saved = loaded?.record === recordId ? loaded.part : null;
  const [opening, setOpening] = React.useState<number | { intent: AnswerArrival; record: string } | null>(null);
  const opened = React.useCallback(() => setOpening(null), []);
  const [state, setState] = React.useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = React.useState<string | null>(null);
  const [cache, setCache] = React.useState<{ url: string; faceHash: string | null; faceSpace: "analysis" | "preview"; origin: "stored" } | null | undefined>(undefined);
  const [kept, setKept] = React.useState<boolean | null>(null);
  const [storedError, setStoredError] = React.useState<string | null>(null);
  const [meshTick, setMeshTick] = React.useState(0);
  const [drop, setDrop] = React.useState<{ url: string | null; faceHash: string | null; faceSpace: "analysis" | "preview"; error: string | null; loading: boolean } | null>(null);
  const [dropped, setDropped] = React.useState<File | null>(null);
  const [destination, setDestination] = React.useState<PartDestination | null>(null);
  const [quotaClosed, setQuotaClosed] = React.useState(false);
  const [reload, setReload] = React.useState(0);
  const recheckSummaryPending = React.useRef<{ record: string; text: string } | null>(null);
  // Keep the comparison with the request that owns this page, across saved-record reloads.
  const [comparison, setComparison] = React.useState<(ShopUpdate & { sessionId: number | null }) | null>(null);
  // A re-check of a saved part from the file its organization kept (no file here, no check used).
  // worker: the stage, when the kept file is large enough to be re-priced on ScaleCAD's worker.
  // done: what the re-check changed, said until closed (buyer-04: a 4-second note went unseen and the page
  // looked the same). error: the refusal in plain words, the server's own under Details.
  const [stored, setStored] = React.useState<
    { s: "running"; what: string; worker?: string; moved?: boolean } | { s: "done"; text: string; record: string } | { s: "error"; msg: string; detail: string | null; limit: boolean } | null
  >(null);
  const closeComparison = React.useCallback(() => {
    setComparison(null);
    setStored(cur => cur?.s === "running" ? cur : null);
  }, []);
  const sessionDone = session?.status === "done";
  // A finished check is on screen here: the work bar lets it go.
  React.useEffect(() => {
    if (session && session.status !== "running") markCheckOpened(session.id);
  }, [session?.id, session?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  // Search can open another price on this very record without remounting the page.
  React.useEffect(() => {
    setDestination(openingView(query));
  }, [query]);

  // The page keeps the arrival across Retry. History gets a new page without that claim.
  const arrival = React.useRef<AnswerArrival | null | undefined>(undefined);
  React.useEffect(() => {
    if (arrival.current === undefined) arrival.current = takeSavedAnswer(partKey, initialRecordId);
    let live = true;
    setState((s) => (saved ? s : "loading"));
    loadSavedPart(partKey, recordId)
      .then((p) => {
        if (!live) return;
        const retryAnswer = !!p.latestError && recordId === initialRecordId &&
          arrival.current?.isCurrent() === true;
        setLoaded({ record: recordId, part: p, retryAnswer });
        // Keep the one-time intent until PriceAccess mounts the exact saved answer.
        if (!p.latestError && arrival.current != null) {
          const intent = arrival.current;
          arrival.current = null;
          if (recordId === initialRecordId && p.latest?.result && p.latest.id === recordId &&
              p.latest.mesh_hash === partKey) setOpening({ intent, record: p.latest.id });
        }
        setState("ready");
        // A finished re-check's button reads "Re-checking…" until its record is on the page.
        const pending = recheckSummaryPending.current;
        if (pending && pending.record === recordId) {
          setStored(p.latestError || p.latest?.id !== pending.record
            ? { s: "error", msg: "Couldn’t refresh this price.", detail: p.latestError, limit: false }
            : { s: "done", ...pending });
          recheckSummaryPending.current = null;
          setStoredRecheck(null);
        }
      })
      .catch((e) => {
        if (!live) return;
        if (recheckSummaryPending.current?.record === recordId) {
          setStored({ s: "error", msg: "Couldn’t refresh this price.", detail: e instanceof Error ? e.message : null, limit: false });
          recheckSummaryPending.current = null;
          setStoredRecheck(null);
        }
        setError(e instanceof Error ? e.message : "This part didn't load.");
        setState("error");
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [partKey, sessionDone, reload, recordId, initialRecordId]);
  // Leaving the part forgets its re-check's button state (the re-check itself goes on server-side).
  React.useEffect(() => () => setStoredRecheck(null), [partKey]);

  // A fixed file uploaded from a problem card is that part's next revision: link them once the check is
  // saved, and read this part's links (either way) for the header.
  const [revisions, setRevisions] = React.useState<Revisions | null>(null);
  const revisionFrom = revisionForSession(session?.id);
  const linked = React.useRef<number | null>(null);
  React.useEffect(() => {
    if (!revisionFrom || !session || session.status !== "done" || !session.key || session.key === revisionFrom.key || linked.current === session.id) return;
    linked.current = session.id;
    void linkRevision(session.key, revisionFrom).then((r) => r && setRevisions(r));
  }, [revisionFrom, session]);
  React.useEffect(() => {
    let live = true;
    void fetchRevisions(partKey).then((r) => live && r && setRevisions(r));
    return () => {
      live = false;
    };
  }, [partKey, sessionDone]);

  // Still verify source retention when this tab already has the current check's 3D view.
  const hasLivePreview = !!session?.preview.url;
  // The URL on screen stays valid until a new one replaces it: a re-check starting must not pull it away.
  const meshSlot = React.useRef<UrlSlot | null>(null);
  React.useEffect(() => {
    let live = true;
    setStoredError(null);
    const request = hasLivePreview
      ? fetchSourceKept(partKey).then((kept) => ({ mesh: null, kept, error: null }))
      : loadPartMesh(partKey, null, (k) => live && setKept(k));
    request.then((r) => {
      if (!live) return;
      setKept(r.kept);
      setStoredError(r.error);
      meshSlot.current ??= urlSlot();
      if (!r.mesh) {
        setCache(null);
        meshSlot.current.clear();
        return;
      }
      const url = meshSlot.current.set(r.mesh.blob);
      setCache({ url, faceHash: r.mesh.faceHash, faceSpace: r.mesh.faceSpace, origin: r.mesh.origin });
    });
    return () => {
      live = false;
    };
  }, [partKey, sessionDone, meshTick, hasLivePreview]);
  React.useEffect(() => () => meshSlot.current?.clear(), [partKey]);

  // A re-check that stopped before any answer (out of checks) leaves the saved answers in place.
  const stoppedEarly = !!session && session.status === "failed" && !session.validation && session.failure?.kind === "quota" && !!saved;
  const activeCheck = stoppedEarly ? null : session;
  const data = React.useMemo(
    () => (activeCheck ? liveData(activeCheck, saved) : saved ? savedData(partKey, saved) : null),
    [activeCheck, saved, partKey],
  );
  // A different saved price needs a fresh view. A late save still targets the old one.
  const [previousView, setPreviousView] = React.useState<RecordView | null>(null);
  const view = recordView(previousView, data?.decisionId ?? null);
  if (view !== previousView) setPreviousView(view);

  const mesh: MeshSource = React.useMemo(() => {
    if (session?.preview.url) return liveMesh(session);
    // A re-check of a part this browser already shows: keep that view while the check's own preview loads.
    if (session && session.preview.status === "loading" && !cache) return liveMesh(session);
    if (drop) return { url: drop.url, faceHash: drop.faceHash, faceSpace: drop.faceSpace, kind: "glb", origin: drop.url ? "drop" : null, loading: drop.loading, error: drop.error };
    if (cache) return { url: cache.url, faceHash: cache.faceHash, faceSpace: cache.faceSpace, kind: "glb", origin: cache.origin, loading: false, error: null };
    return { url: null, faceHash: null, faceSpace: "preview", kind: "glb", origin: null, loading: cache === undefined, error: session?.preview.error ?? storedError, busy: !!session?.preview.busy, server: session?.preview.server ?? null };
  }, [session, drop, cache, storedError]);

  const onDropFile = React.useCallback(
    async (file: File) => {
      setDrop({ url: null, faceHash: null, faceSpace: "preview", error: null, loading: true });
      const r = await previewFromFile(file, partKey);
      if (r.ok) {
        setDropped(file);
        setDrop({ url: r.url, faceHash: r.faceHash, faceSpace: r.faceSpace, error: null, loading: false });
      } else setDrop({ url: null, faceHash: null, faceSpace: "preview", error: r.error, loading: false });
    },
    [partKey],
  );

  const file = session?.file ?? dropped;
  // A re-check keeps the orientation of the check on screen unless it asks for another.
  const shownOrientation = activeCheck ? activeCheck.orientation : orientationParam(matOf(recordOf(data?.validation) ?? recordOf(data?.cost)));
  const storedRunning = stored?.s === "running";
  // Show one record and keep it in the URL (?record=), so a reload shows it too.
  const showRecord = React.useCallback((id: string | null) => {
    setRecheckId(null);
    setRecordId(id);
    try {
      const u = new URL(window.location.href);
      if (id === null) u.searchParams.delete("record");
      else u.searchParams.set("record", id);
      window.history.replaceState(window.history.state, "", `${u.pathname}${u.search}${u.hash}`);
    } catch {
      /* the page still shows it */
    }
  }, []);
  const recheck = React.useCallback(
    (opts?: RecheckOptions) => {
      const shop = opts?.shop;
      const source = shop?.file ?? file;
      const materialClass = recheckMaterial(opts?.materialClass, activeCheck, data?.cost);
      // A quantity typed in Other quantity is priced by the model from the kept file (no check used),
      // then shown: the page, the problem costs and the fix savings all move to it.
      const requested = opts?.qty;
      const qty = requested != null ? withQuantity(data?.cost?.quantities ?? [], requested) : null;
      // A new estimate can use a different material. Keep the order and view, not the old grade.
      const current = openingView(new URLSearchParams(window.location.search));
      const openPrice = () => setDestination(requested == null
        ? { ...current, lens: shop ? "shop" : current.lens, grade: null }
        : { lens: "cost", qty: requested, grade: null });
      if (source && !((qty || shop) && kept === true)) {
        setQuotaClosed(false);
        showRecord(null);
        openPrice();
        const id = startCheck(source, {
          materialClass: materialClass ?? undefined,
          quantity: opts?.qty,
          sample: session?.sample,
          orientation: opts?.orientation !== undefined ? opts.orientation : shownOrientation,
        });
        setComparison(shop ? { ...shop, sessionId: id } : null);
        setRecheckId(id);
        return;
      }
      // No file in this browser: price it again from the kept file. The decision is saved like an
      // upload's, so reloading the part shows it.
      if (kept !== true || storedRunning) return;
      const what = requested != null ? `at ${qtyWord(requested)}`
        : opts?.materialClass === null ? "with automatic material selection"
        : opts?.materialClass ? `in ${MATERIAL_WORD[opts.materialClass] ?? opts.materialClass}`
        : "with your machines and conditions";
      // What the page shows now, to say what the re-check changed against it.
      const before = data?.cost ?? null;
      // An unchanged estimate can return a record already on the page.
      const knownIds = new Set((saved?.decisions ?? []).map((d) => d.id));
      const pageQty = opts?.qty ?? current.qty ?? openingQty(quantitiesOf(before), saved?.context?.resolved_annual_volume ?? saved?.context?.annual_volume ?? null);
      setComparison(shop ? { ...shop, sessionId: null } : null);
      setStored({ s: "running", what });
      // The button that started it says so where it was pressed (the toast sits by the 3D view).
      const startedAt = Date.now();
      setStoredRecheck({ key: partKey, startedAt, worker: false });
      const onWorker = (stage: string, moved: boolean) => {
        setStoredRecheck({ key: partKey, startedAt, worker: true });
        setStored((cur) => (cur?.s === "running" ? { ...cur, worker: stage, moved } : cur));
      };
      void recheckStored(partKey, { materialClass, qty: qty ?? data?.cost?.quantities, owned: ownedProcessesFrom(shop?.machines ?? saved?.machines ?? []), orientation: shownOrientation, onWorker })
        .then((r) => {
          const answered = r.cost.saved?.id;
          if (!answered) {
            setStoredRecheck(null);
            setStored({ s: "error", msg: "We couldn’t confirm a saved price. The result on this page hasn’t changed.", detail: null, limit: false });
            return;
          }
          invalidateSavedParts();
          // Even an unchanged price needs a successful refresh before showing success.
          setLoaded((prev) => prev?.part.latest?.id === answered ? { ...prev, record: answered } : null);
          recheckSummaryPending.current = { record: answered, text: recheckSummary(before, r.cost, pageQty, answered, knownIds.has(answered)) };
          openPrice();
          // Show the record the re-check answered with, also when it matches an older one (not the newest).
          showRecord(answered);
          setReload((n) => n + 1);
        })
        .catch(async (e: unknown) => {
          setStoredRecheck(null);
          const err = e instanceof RecheckError ? e : null;
          const msg = e instanceof Error ? e.message : "The re-check didn’t finish.";
          setStored({ s: "error", msg, detail: err?.detail ?? null, limit: !!err?.limit });
        });
    },
    [file, kept, storedRunning, partKey, saved?.machines, saved?.decisions, saved?.context, showRecord, activeCheck, session?.sample, data?.cost, shownOrientation],
  );

  if (!destination) return null;
  if (!data) {
    if (state === "error")
      return (
        <main className="world pv" aria-label="Part">
          <div className="pagehead wide">
            <h1 className="ptitle">Part</h1>
          </div>
          <div className="content full">
            <Failed title="This part didn't load" detail={error} onRetry={() => setReload((n) => n + 1)} />
          </div>
        </main>
      );
    return (
      <main className="world pv" aria-label="Part">
        <div className="pagehead wide">
          <h1 className="ptitle">Part</h1>
        </div>
        <div className="content full">
          <div className="panel">
            <Loading rows={5} label="Loading this part" />
          </div>
        </div>
      </main>
    );
  }
  if (!session && saved && !loaded?.retryAnswer && !saved.latest && !saved.validation && !saved.decisions.length) {
    return <PartUses hash={partKey} />;
  }
  if (recordId !== null && saved?.latestError) {
    return (
      <main className="world pv" aria-label="Part">
        <div className="pagehead wide"><h1 className="ptitle">Saved price unavailable</h1></div>
        <div className="content full">
          <Failed title="This record didn’t load" detail={saved.latestError} onRetry={() => setReload(n => n + 1)} />
          <Link className="btn sm" href={R.records}>Open Records</Link>
        </div>
      </main>
    );
  }
  const running = session?.status === "running";
  const reportOpen = activeCheck ? () => recordSavedResult(activeCheck) : undefined;
  const quotaMessage = !session || quotaClosed ? null : session.failure?.kind === "quota" ? session.failure.message : isQuotaErrorMessage(session.result?.costError ?? null) ? session.result!.costError! : null;
  const overlay = (
    <>
      {!session && opening && typeof opening === "object" && data.decisionId === opening.record
        ? <OpenedAnswer session={null} intent={opening.intent} onOpened={opened} />
        : null}
      {session && session.id === opening && !session.panel && !running ? <OpenedAnswer session={session} onOpened={opened} /> : null}
      {session?.sample && !running ? <SampleFlow status={session.status} result={session.result} /> : null}
      {/* Busy prices keep the panel (or, hidden, its button above the tab bar) on screen: the one busy state. */}
      {session && (running || (session.panel && !session.sample) || busyView(session)) && session.status !== "failed" ? (
        <ProgressPanel
          session={session}
          open={session.panel}
          onOpenChange={(o) => setPanel(session.id, o)}
          action={
            !running ? (
              <button className="btn ink sm" type="button" onClick={() => {
                setOpening(session.id);
                setPanel(session.id, false);
              }}>
                Open result
              </button>
            ) : undefined
          }
        />
      ) : null}
      {quotaMessage ? <OutOfChecks message={quotaMessage} onClose={() => setQuotaClosed(true)} /> : null}
      <FirstRun rc={comparison ? { ...comparison, stored, close: closeComparison } : null} />
      <PartUrlSync />
      <OrientPanel recheck={(orientation) => recheck({ orientation })} canRecheck={!!file} />
      {stored && !comparison ? (
        <div className="toast ptoast" role={stored.s === "error" ? "alert" : "status"} aria-live="polite">
          <span>
            {stored.s === "running"
              ? stored.worker
                ? `Re-checking ${data.fileName} ${stored.what}, ${keptToastLine(stored.worker, stored.moved)} · no check used`
                : `Re-checking ${data.fileName} ${stored.what}, from the file kept with this part · no check used`
              : stored.s === "done"
                ? stored.text
                : stored.msg}
            {stored.s === "error" && stored.detail ? (
              <details className="ptoast-details">
                <summary>Details</summary>
                <span>{stored.detail}</span>
              </details>
            ) : null}
          </span>
          {stored.s !== "running" ? (
            <span style={{ marginLeft: "auto", display: "inline-flex", gap: 8 }}>
              {stored.s === "error" && stored.limit ? <Link href={R.billing}>Plans</Link> : null}
              <button className="btn sm ghost" type="button" onClick={() => setStored(null)}>
                Close
              </button>
            </span>
          ) : null}
        </div>
      ) : null}
    </>
  );
  const result = (
    <PartView
      key={view?.key ?? partKey}
      data={data}
      session={activeCheck}
      onAnswerFocus={reportOpen}
      mesh={mesh}
      destination={destination}
      revisions={revisions}
      canRecheck={!!file || kept === true}
      onRecheck={recheck}
      onRetryPrices={() => session && void retryPrices(session.id)}
      onDropFile={session ? undefined : (f) => void onDropFile(f)}
      onRetryPreview={session?.preview.status === "failed" ? () => retryPreview(session.id) : storedError ? () => setMeshTick((n) => n + 1) : undefined}
      sourceKept={kept}
      overlay={overlay}
      file={file}
    />
  );
  if (data.decisionId && !running && !activeCheck?.panel && !activeCheck?.sample) {
    return <PriceAccess hash={partKey} record={data.decisionId}>{result}</PriceAccess>;
  }
  return result;
}
