"use client";

/**
 * Follow a big kept part's re-price or repair on ScaleCAD's worker until it
 * ends, keeping the work bar's line for it current on every page, then hand
 * back the response its route would have given (GET /checks/{id} ``result``).
 * The job runs independently. Retry dropped polls, but stop watching if
 * access ends or this workspace can no longer see the job.
 */
import { API_BASE } from "@/lib/api-base";
import { workspaceFetchRequired } from "@/lib/workspace-binding";
import { markWorkSeen, registerWork, removeWork } from "../work/work-bar";
import { keptWorkLine, type KeptJobStatus } from "./kept-job-model";

export class KeptJobError extends Error {
  readonly code: string | null;
  constructor(message: string, code: string | null) {
    super(message);
    this.name = "KeptJobError";
    this.code = code;
  }
}

const workKey = (checkId: string) => `stored:${checkId}`;

function show(s: KeptJobStatus) {
  const line = keptWorkLine(s);
  registerWork({ key: workKey(s.check_id), persist: true, ...line });
}

async function read(checkId: string): Promise<KeptJobStatus> {
  const res = await workspaceFetchRequired(`${API_BASE}/checks/${encodeURIComponent(checkId)}`, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
  if ([401, 403, 404, 409].includes(res.status)) {
    throw new KeptJobError("This workspace no longer has access to the job. Reopen Home and check the active workspace.", "job_unavailable");
  }
  if (!res.ok) throw new Error(`job ${res.status}`);
  const job = (await res.json().catch(() => null)) as KeptJobStatus | null;
  if (job?.check_id !== checkId) {
    throw new KeptJobError("We couldn’t confirm this job’s result. Check the active workspace before retrying.", "job_unconfirmed");
  }
  return job;
}

/** Wait for the job; ``onStage`` hears each new stage. Resolves with the route's response. */
export async function waitForKeptJob<T>(first: KeptJobStatus, onStage?: (stage: string) => void): Promise<T> {
  show(first);
  onStage?.(first.stage);
  let last = first.stage;
  for (let misses = 0; ; ) {
    await new Promise((r) => setTimeout(r, misses ? Math.min(30_000, 3000 * misses) : 2500));
    let s: KeptJobStatus;
    try {
      s = await read(first.check_id);
      misses = 0;
    } catch (error) {
      if (error instanceof KeptJobError) {
        removeWork(workKey(first.check_id));
        throw error;
      }
      misses += 1;
      continue;
    }
    show(s);
    if (s.stage !== last) {
      last = s.stage;
      onStage?.(s.stage);
    }
    if (s.status === "done") {
      // Seen where it was asked for: the part page that is waiting for it.
      if (typeof window !== "undefined" && s.mesh_hash && window.location.pathname.includes(s.mesh_hash)) markWorkSeen(workKey(s.check_id));
      return s.result as T;
    }
    if (s.status === "failed") throw new KeptJobError(s.error?.message ?? "It didn’t finish on the worker. Nothing was charged.", s.error?.code ?? null);
  }
}
