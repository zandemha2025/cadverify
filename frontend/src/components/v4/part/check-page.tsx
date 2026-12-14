"use client";

/**
 * /app/check: takes the picked or dropped file, runs the real
 * check, shows its progress, and hands over to the part page as soon as the
 * first answer lands. Where a check stops early (out of checks, phone, a file
 * that can't be read, an open shell, an assembly), it says so here.
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { useShell } from "../shell";
import { takePendingFile, takePendingLink } from "../pending-file";
import { noteRevision, takePendingRevision } from "./revision-link";
import { R } from "../routes";
import { markCheckOpened, readsAsBodies, resumableSession, startCheck, useSession, retryPrices, retryPreview, setPanel, type CheckSession } from "./store";
import { StartScreen } from "./start";
import { OutOfChecks } from "./blocked";
import { DesignImportBanner, PhoneGateView, useHeldPart } from "../moments";
import { designIdFromSearch, designRevisionFromSearch, importDesignStep } from "@/lib/verify/design-import";
import { ProgressPanel } from "./progress";
import { PartView, type MeshSource } from "./part-view";
import { liveData } from "./data";
import { CantReadView } from "./cant-read";
import { RepairView } from "./repair";
import { AssemblyView } from "./assembly";
import { SampleFlow } from "../home/sample-result";
import { checkDestination, type CheckDestination } from "@/lib/check-capacity";
import { followServerCheck, startLinkCheck, startStoredCheck } from "./stored-check";
import { StoredCheckView } from "./stored-check-view";
import { checkContext, handoverHref, type CheckContext } from "./check-context";
import { familyOf } from "../fix/problems";
import "./part.css";

export function liveMesh(s: CheckSession): MeshSource {
  return { url: s.preview.url, faceHash: s.preview.faceHash, faceSpace: s.preview.faceSpace, kind: "glb", origin: s.preview.url ? "live" : null, loading: s.preview.status === "loading", error: s.preview.error, busy: !!s.preview.busy, server: s.preview.server ?? null };
}

export function CheckPage({ recoverHeld = false }: { recoverHeld?: boolean }) {
  const { uploadAccess } = useShell();
  const canCheck = uploadAccess === "ready";
  const held = useHeldPart(recoverHeld && canCheck);
  const router = useRouter();
  const [sid, setSid] = React.useState<number | null>(null);
  // A big or compressed file: uploaded to storage, checked on the worker (stored-check.ts).
  const [stored, setStored] = React.useState<number | null>(null);
  const [picked, setPicked] = React.useState<File | null>(null);
  const [view, setView] = React.useState<"progress" | "cant" | "repair">("progress");
  const session = useSession(sid);
  const data = React.useMemo(() => (session ? liveData(session, null) : null), [session]);
  const mesh = React.useMemo(() => (session ? liveMesh(session) : null), [session]);
  const started = React.useRef(false);
  // What the cost breakdown's Check another part (or an old issue link) carried: the
  // material and quantity the next check prices with, or the problem to open.
  const [carried, setCarried] = React.useState<CheckContext>({ material: null, qty: null, issue: null });
  const carriedRef = React.useRef(carried);
  const carriedFor = React.useRef<number | null>(null);
  // Design Studio's "Verify revision n" (?design=<id>&revision=<n>): the exact STEP revision, checked like an upload.
  const [design, setDesign] = React.useState<{ state: "loading" | "done" | "error"; name?: string; revision: number | null; detail?: string } | null>(null);

  // A Studio download or a phone check can finish while access is refreshing.
  // Keep the request in this workspace until both answers allow it.
  const [request, setRequest] = React.useState<{ file: File; sample?: boolean; destination?: CheckDestination } | { url: string } | null>(null);
  const begin = React.useCallback((file: File, opts: { sample?: boolean } = {}) => {
    setDesign(null);
    setRequest({ file, ...opts });
  }, []);
  const beginLink = React.useCallback((url: string) => {
    setDesign(null);
    setRequest({ url });
  }, []);

  const designImport = React.useRef(0);
  const receiveFile = React.useCallback((next: NonNullable<ReturnType<typeof takePendingFile>>) => {
    designImport.current++;
    if (next.intent === "check") return begin(next.file);
    // A new selection in the top bar has no connection to the previous part.
    takePendingRevision();
    carriedFor.current = null;
    carriedRef.current = { material: null, qty: null, issue: null };
    setCarried(carriedRef.current);
    setDesign(null);
    setRequest(null);
    setSid(null);
    setStored(null);
    setPicked(next.file);
  }, [begin]);

  React.useEffect(() => {
    if (!request || !canCheck) return;
    if ("file" in request && !request.sample) {
      if (!request.destination) {
        const controller = new AbortController();
        void checkDestination(request.file, controller.signal).then(destination => {
          if (!controller.signal.aborted) setRequest(current => current === request ? { ...request, destination } : current);
        });
        return () => controller.abort();
      }
      if (request.destination.kind === "hold") return;
    }
    setRequest(null);
    setPicked(null);
    if ("url" in request) {
      setSid(null);
      setStored(startLinkCheck(request.url, { materialClass: carriedRef.current.material ?? undefined }));
      return;
    }
    const { file: f, sample } = request;
    setView("progress");
    // The sample is the sample: it never takes the carried material or quantity.
    const c = sample ? null : carriedRef.current;
    const materialClass = c?.material ?? undefined;
    if (request.destination?.kind === "worker") {
      setSid(null);
      setStored(startStoredCheck(f, { materialClass }));
      return;
    }
    setStored(null);
    // A fixed file uploaded from a problem card: the part it fixes rides along to the part page.
    const revisionOf = sample ? null : takePendingRevision();
    const id = startCheck(f, { sample, materialClass, quantity: c?.qty ?? null });
    if (revisionOf) noteRevision(id, revisionOf);
    carriedFor.current = c ? id : null;
    setSid(id);
  }, [request, canCheck]);

  React.useEffect(() => {
    if (started.current) return;
    const search = window.location.search;
    const query = new URLSearchParams(search);
    // Following an already submitted server job doesn't start an upload.
    const job = !recoverHeld && !query.has("design") && query.get("job");
    if (job) {
      started.current = true;
      setStored(followServerCheck(job));
      return;
    }
    if (!canCheck) return;
    if (recoverHeld && !held.ready) return;
    started.current = true;
    if (recoverHeld) {
      window.history.replaceState(window.history.state, "", R.check);
      if (held.file) setPicked(held.file);
      return;
    }
    const ctx = checkContext(search);
    carriedRef.current = ctx;
    setCarried(ctx);
    const f = takePendingFile();
    if (f) return receiveFile(f);
    const pastedLink = takePendingLink();
    if (pastedLink) return beginLink(pastedLink);
    if (query.has("design")) {
      // Read once, then drop the params so Back or a reload can't import (and check) it again.
      window.history.replaceState(window.history.state, "", R.check);
      const id = designIdFromSearch(search);
      const rawRevision = query.get("revision");
      const revision = designRevisionFromSearch(search);
      if (!id) return setDesign({ state: "error", revision: null, detail: "That Design Studio link isn't valid. Open the design again from Design Studio." });
      if (rawRevision !== null && revision === null) return setDesign({ state: "error", revision: null, detail: "That design revision isn't valid. Open the design again from Design Studio." });
      setDesign({ state: "loading", revision });
      const attempt = ++designImport.current;
      void importDesignStep(id, fetch, revision)
        .then((file) => {
          if (attempt !== designImport.current) return;
          begin(file);
          setDesign({ state: "done", name: file.name, revision, detail: [revision != null ? `Revision ${revision}` : null, "STEP from Design Studio", "checking now"].filter(Boolean).join(" · ") });
        })
        .catch((e) => {
          if (attempt === designImport.current)
            setDesign({ state: "error", revision, detail: e instanceof Error ? e.message : "The design couldn't be imported." });
        });
      return;
    }
    // Back on this page with no new file: the check that was left (still running, or
    // finished and not yet looked at) carries on here, rather than a blank start.
    const resume = resumableSession();
    if (resume != null) setSid(resume);
  }, [canCheck, begin, beginLink, recoverHeld, held.ready, held.file, receiveFile]);

  // Too heavy for the web process: the same file went to the worker's check; show that one.
  React.useEffect(() => {
    if (session?.failure?.kind !== "worker") return;
    const storedId = session.failure.storedId;
    setSid(null);
    setStored(storedId);
  }, [session?.failure]);

  // A finished check is on screen here: the work bar lets it go.
  React.useEffect(() => {
    if (session && session.status !== "running") markCheckOpened(session.id);
  }, [session?.id, session?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  // A file picked from the top bar while this page is open.
  React.useEffect(() => {
    if (!canCheck) return;
    const onFocus = () => {
      if (!started.current) return;
      const f = takePendingFile();
      if (f) receiveFile(f);
    };
    window.addEventListener("focus", onFocus);
    const t = window.setInterval(onFocus, 500);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearInterval(t);
    };
  }, [receiveFile, canCheck]);

  // Hand over to the part page once the first answer lands on a closed solid, or on a
  // file of several bodies the part page reads body by body.
  React.useEffect(() => {
    if (!session?.key) return;
    const v = session.validation;
    if (v && (v.geometry.is_watertight || readsAsBodies(v, session.file.name)) && (session.status === "running" || session.status === "done")) {
      // A check started with what the cost breakdown carried opens on Cost at that quantity (or on the carried problem).
      const c = carriedFor.current === session.id ? carriedRef.current : null;
      router.replace(c ? handoverHref(session.key, c, c.issue ? familyOf(c.issue).id : null) : R.part(session.key));
    }
  }, [session?.key, session?.validation, session?.status, session?.file.name, session?.id, router]);

  if (recoverHeld && canCheck && !held.ready) return <p role="status">Opening your part…</p>;
  if (uploadAccess === "phone" && (request || picked)) {
    const file = request && "file" in request ? request.file : picked;
    return <PhoneGateView fileName={file?.name} onVerified={() => undefined} />;
  }
  if (request && !canCheck) return <StartScreen file={null} onFile={setPicked} onClear={() => setPicked(null)} onCheck={() => picked && begin(picked)} />;
  if (request && "file" in request && !request.sample) {
    const hold = request.destination?.kind === "hold" ? request.destination : null;
    return (
      <StartScreen
        file={request.file}
        checkingSize={!hold}
        sizeRefusal={hold}
        onFile={file => { setRequest(null); setStored(null); setSid(null); setPicked(file); }}
        onClear={() => { setRequest(null); setStored(null); setSid(null); setPicked(null); }}
        onCheck={() => begin(request.file)}
      />
    );
  }
  if (stored != null) return <StoredCheckView id={stored} onPick={(file) => begin(file)} onRetried={setStored} />;
  const designBanner = design ? <DesignImportBanner state={design.state} name={design.name} revision={design.revision} detail={design.detail} onDismiss={design.state === "done" ? () => setDesign(null) : undefined} /> : null;
  if (!session) {
    const notice = recoverHeld && held.ready && !held.file && !picked
      ? <p role="status">Your file is no longer waiting in this browser. Choose it again to start a check.</p>
      : designBanner;
    return <StartScreen file={picked} onFile={setPicked} onClear={() => setPicked(null)} onCheck={() => picked && begin(picked)} onLink={beginLink} notice={notice} carried={carried} />;
  }
  const f = session.failure;
  if (session.status === "assembly" && session.assembly) return <AssemblyView session={session} onPick={(file) => begin(file)} />;
  if (f?.kind === "quota")
    return (
      <>
        {/* A file held on this device still needs confirmation after checkout. */}
        <StartScreen file={picked ?? session.file} onFile={(file) => setPicked(file)} onClear={() => setPicked(null)} onCheck={() => begin(picked ?? session.file)} onLink={beginLink} carried={carried} />
        <OutOfChecks message={f.message} file={session.sample ? null : session.file} />
      </>
    );
  if (f?.kind === "phone")
    return <PhoneGateView fileName={session.file.name} onVerified={() => undefined} onContinue={() => begin(session.file, { sample: session.sample })} continueLabel="Check the part" />;
  if (f?.kind === "unreadable") return <CantReadView session={session} onPick={(file) => begin(file)} onRetry={f.retry ? () => begin(session.file) : undefined} />;
  if (session.status === "stopped") {
    if (view === "repair") return <RepairView session={session} onPick={(file) => begin(file)} onBack={() => setView("cant")} />;
    return (
      <CantReadView
        session={session}
        onPick={(file) => begin(file)}
        onRepair={() => setView("repair")}
        overlay={
          view === "progress" ? (
            <ProgressPanel
              session={session}
              open={session.panel}
              onOpenChange={(o) => {
                setPanel(session.id, o);
                if (!o) setView("cant");
              }}
              action={
                <button className="btn ink sm" type="button" onClick={() => setView("cant")}>
                  See what&apos;s wrong
                </button>
              }
            />
          ) : null
        }
      />
    );
  }
  // Running before the first answer, or interrupted. Still busy after asking again, or stopped on
  // ScaleCAD's side: the progress panel stays, with its calm notice and Try again (same file).
  const stillBusy = f?.kind === "busy" || f?.kind === "server";
  return (
    <PartView
      data={data!}
      session={session}
      mesh={mesh!}
      canRecheck
      onRecheck={() => begin(session.file, { sample: session.sample })}
      onRetryPrices={() => void retryPrices(session.id)}
      onRetryPreview={() => retryPreview(session.id)}
      overlay={
        session.status === "running" || stillBusy ? (
          <>
            {design?.state === "done" ? <div className="design-note">{designBanner}</div> : null}
            <ProgressPanel session={session} open={session.panel} onOpenChange={(o) => setPanel(session.id, o)} onRetryCheck={() => begin(session.file, { sample: session.sample })} />
          </>
        ) : session.sample ? (
          <SampleFlow status={session.status} result={session.result} />
        ) : null
      }
    />
  );
}
