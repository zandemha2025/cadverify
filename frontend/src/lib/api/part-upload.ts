/**
 * A big CAD file, uploaded straight to storage in parts, resumable.
 *
 * POST /uploads/multipart (purpose "part", the file's SHA-256, an Idempotency-Key)
 * returns the upload's part plan and a URL per part: presigned S3 URLs in
 * production ("s3"), or the API's own part path on a local-storage server
 * ("relay", PUT through the same-origin proxy). Up to three parts go at once,
 * each retried with backoff; a dropped connection only re-sends that part.
 *
 * Resume: after a fresh hash, a matching file, workspace, account and purpose
 * can reuse this browser's Idempotency-Key. Picking the same file again
 * after a reload re-initiates with that key, asks which parts arrived
 * (GET /uploads/{id}/parts) and sends only the rest. The server checks the
 * SHA-256 of the whole file on the worker before anything is checked.
 */
import { browserWorkspace, UNCONFIRMED_WORKSPACE, WORKSPACE_CHANGED, workspaceFetchRequired } from "../workspace-binding.ts";
import { createSHA256 } from "hash-wasm";
import { API_BASE } from "@/lib/api-base";
import { LEGACY_RESUME_PREFIX, RESUME_PREFIX, backoffMs, freshRecord, partRange, partTarget, resumeKey, resumeScope, retryableStatus, type ResumeRecord, type UploadDestination, type UploadPurpose, type ZipIntent } from "./part-upload-plan";

export { resumeKey, type ResumeRecord } from "./part-upload-plan";

export const HASH_CHUNK_BYTES = 8 * 1024 * 1024;
const PARALLEL = 3;
const TRIES = 5;

export type UploadPhase = "hashing" | "uploading" | "finishing";

export interface UploadProgress {
  phase: UploadPhase;
  /** Bytes hashed or uploaded so far (of ``total``). */
  done: number;
  total: number;
  /** Parts already in storage from an earlier attempt. */
  resumed?: number;
}

export interface UploadedPart {
  uploadId: string;
  sha256: string;
  resumeKey: string;
}

export class PartUploadError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly retryable: boolean;
  constructor(message: string, status: number, code: string | null, retryable: boolean) {
    super(message);
    this.name = "PartUploadError";
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

/* ---------------------------------------------------------------- */
/*  Resume records                                                   */
/* ---------------------------------------------------------------- */

function readResume(key: string): ResumeRecord | null {
  try {
    const raw = window.localStorage.getItem(key);
    const r = freshRecord(raw ? (JSON.parse(raw) as ResumeRecord) : null);
    if (!r || r.key !== key || !/^part-[a-f0-9-]{36}$/.test(r.idem)) return null;
    if (r.uploadId !== null && !/^[a-zA-Z0-9_-]{1,128}$/.test(r.uploadId)) return null;
    return r;
  } catch {
    return null;
  }
}

function writeResume(r: ResumeRecord): void {
  try {
    window.localStorage.setItem(r.key, JSON.stringify(r));
  } catch {
    /* private mode: the upload still works, it just won't resume after a reload */
  }
}

export function forgetResume(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* nothing kept */
  }
}

/** Uploads this browser started and hasn't finished (for "pick it again to finish"). */
export function pendingUploads(): ResumeRecord[] {
  const out: ResumeRecord[] = [];
  const owner = browserWorkspace.identity();
  try {
    // V1 had no owner. Never reopen it, even for a file with matching metadata.
    for (let i = window.localStorage.length - 1; i >= 0; i--) {
      const k = window.localStorage.key(i);
      if (!k || !(k.startsWith(RESUME_PREFIX) || k.startsWith(LEGACY_RESUME_PREFIX))) continue;
      const r = readResume(k);
      if (!r) window.localStorage.removeItem(k);
      else if (owner && k.startsWith(resumeScope(owner)) && r.uploadId) out.push(r);
    }
  } catch {
    /* none */
  }
  return out;
}

/* ---------------------------------------------------------------- */
/*  Requests                                                         */
/* ---------------------------------------------------------------- */

async function problem(res: Response, fallback: string): Promise<PartUploadError> {
  const body = (await res.json().catch(() => null)) as { detail?: unknown; code?: unknown; message?: unknown } | null;
  // The API answers {code, message} at the top level, or under detail.
  const d = body?.detail ?? (body && typeof body.message === "string" ? body : undefined);
  if (d && typeof d === "object") {
    const o = d as { message?: unknown; code?: unknown };
    return new PartUploadError(typeof o.message === "string" ? o.message : fallback, res.status, typeof o.code === "string" ? o.code : null, retryableStatus(res.status));
  }
  return new PartUploadError(typeof d === "string" ? d : fallback, res.status, null, retryableStatus(res.status));
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new DOMException("aborted", "AbortError"));
    }, { once: true });
  });
}

/** SHA-256 of the whole file, read in 8 MiB slices (never the whole file in memory). */
export async function hashFile(file: Blob, onBytes?: (n: number) => void, signal?: AbortSignal): Promise<string> {
  const h = await createSHA256();
  h.init();
  let done = 0;
  for (let start = 0; start < file.size; start += HASH_CHUNK_BYTES) {
    if (signal?.aborted) throw new DOMException("aborted", "AbortError");
    const buf = new Uint8Array(await file.slice(start, Math.min(file.size, start + HASH_CHUNK_BYTES)).arrayBuffer());
    h.update(buf);
    done += buf.byteLength;
    onBytes?.(done);
  }
  return h.digest("hex");
}

/** No webhook URL, secret or manifest contents belong in the resume record. */
async function zipFingerprint(job: ZipIntent, signal?: AbortSignal): Promise<string | undefined> {
  if (job.kind === "batch" && job.webhook !== false) return undefined;
  const manifest = job.manifest ? [job.manifest.name, await hashFile(job.manifest, undefined, signal)] : null;
  const settings = job.kind === "batch" ? [job.concurrencyLimit] : [job.quantity, job.materialClass];
  return hashFile(new Blob([JSON.stringify([job.kind, settings, manifest])]), undefined, signal);
}

interface Receipt {
  direct_upload_id: string;
  purpose: UploadPurpose;
  filename: string;
  size_bytes: number;
  checksum_sha256: string;
  status: string;
}

interface Initiated extends Receipt {
  upload_id: string;
  transport: "s3" | "relay" | null;
  part_size_bytes: number;
  part_count: number;
  parts: { part_number: number; url: string }[];
  part_urls_complete: boolean;
  idempotent_replay: boolean;
}

function mismatch(): never {
  throw new PartUploadError("The server’s upload details don’t match this file. Reopen Home and choose the file again.", 409, "UPLOAD_MISMATCH", false);
}

function checkReceipt(r: Receipt, file: File, purpose: UploadPurpose, sha256: string, uploadId: string) {
  if (!r || r.direct_upload_id !== uploadId || r.purpose !== purpose || r.filename !== file.name ||
    r.size_bytes !== file.size || r.checksum_sha256 !== sha256) mismatch();
}

async function putPart(url: string, body: Blob, relay: boolean, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  if (!browserWorkspace.identity()) throw new PartUploadError("Your workspace changed. Reopen Home.", 409, "workspace_changed", false);
  // Refuse redirects so the browser can't forward a CAD chunk to a new origin.
  const init: RequestInit = { method: "PUT", body, signal, redirect: "error" };
  let res: Response;
  try {
    res = relay
      ? await workspaceFetchRequired(url, init)
      : await fetch(url, { ...init, credentials: "omit", referrerPolicy: "no-referrer" });
  } catch {
    signal.throwIfAborted();
    throw new PartUploadError("The connection dropped during the upload.", 0, "network", true);
  }
  if (!res.ok) {
    if (relay) throw await problem(res, "A part of the upload was refused.");
    throw new PartUploadError("Storage refused part of the upload.", res.status, null, retryableStatus(res.status) || res.status === 403);
  }
  const etag = res.headers.get("ETag") || (relay && (await res.json().catch(() => null))?.etag);
  if (typeof etag !== "string" || !etag) throw new PartUploadError("Storage didn't confirm a part of the upload.", res.status, "NO_ETAG", false);
  return etag;
}

async function freshUrl(uploadId: string, partNumber: number, signal: AbortSignal): Promise<string> {
  const res = await workspaceFetchRequired(`${API_BASE}/uploads/${uploadId}/parts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ part_numbers: [partNumber] }),
    signal,
  });
  if (!res.ok) throw await problem(res, "The upload's part links couldn't be renewed.");
  const body = await res.json();
  if (body?.direct_upload_id !== uploadId || body.parts?.length !== 1 || body.parts[0]?.part_number !== partNumber) mismatch();
  return body.parts[0].url;
}

/**
 * Upload a part or ZIP. Return its ID for the initial submission or for
 * recovering the same check or batch after the earlier reply was lost.
 */
export async function uploadPart(
  file: File,
  onProgress?: (p: UploadProgress) => void,
  signal?: AbortSignal,
  purpose: UploadPurpose = "part",
  job?: ZipIntent,
): Promise<UploadedPart> {
  if (purpose === "batch_zip" ? !job || !["batch", "catalog"].includes(job.kind) : !!job) mismatch();
  if (!(await browserWorkspace.confirmUpload())) throw new PartUploadError(UNCONFIRMED_WORKSPACE, 409, "access_unconfirmed", true);
  const sha256 = await hashFile(file, (n) => onProgress?.({ phase: "hashing", done: n, total: file.size }), signal);
  const intent = job ? await zipFingerprint(job, signal) : undefined;
  const owner = browserWorkspace.identity();
  if (!owner) throw new PartUploadError(UNCONFIRMED_WORKSPACE, 409, "workspace_changed", false);
  const key = resumeKey(file, owner, purpose, sha256, job?.kind);
  let record = readResume(key);
  if (!record || record.sha256 !== sha256) {
    record = {
      key,
      idem: `part-${crypto.randomUUID()}`,
      sha256,
      intent,
      uploadId: null,
      name: file.name,
      size: file.size,
      savedAt: Date.now(),
    };
    writeResume(record);
  }
  onProgress?.({ phase: "uploading", done: 0, total: file.size });

  const init = await workspaceFetchRequired(`${API_BASE}/uploads/multipart`, {
    method: "POST",
    headers: { "content-type": "application/json", "Idempotency-Key": record.idem },
    body: JSON.stringify({
      purpose,
      filename: file.name,
      content_type: purpose === "batch_zip" ? "application/zip" : file.type || "",
      size_bytes: file.size,
      checksum_sha256: sha256,
    }),
    signal,
  });

  if (!init.ok) {
    const err = await problem(init, "The upload didn't start.");
    // A quota refusal doesn't identify abandoned uploads. Other tabs can still need them.
    if ((init.status === 409 && err.code !== "workspace_changed") || init.status === 410) forgetResume(key);
    throw err;
  }
  const up = (await init.json()) as Initiated;
  if (typeof up?.upload_id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(up.upload_id)) mismatch();
  if (record.uploadId && up.upload_id !== record.uploadId) mismatch();
  checkReceipt(up, file, purpose, sha256, up.upload_id);
  const result = { uploadId: up.upload_id, sha256, resumeKey: key };
  const replay = up.idempotent_replay === true && record.uploadId === up.upload_id;
  if (job && ["attached", "preparing", "prepared", "consumed", "failed"].includes(up.status)) {
    if (replay && intent && record.intent === intent && up.status !== "failed") return result;
    forgetResume(key);
    throw new PartUploadError("We couldn’t confirm the earlier job. Open Batches or Catalog runs to review it before choosing the ZIP again.", 409, "BATCH_UPLOAD_UNCONFIRMED", false);
  }
  if (up.status === "completed") {
    writeResume({ ...record, intent, uploadId: up.upload_id, savedAt: Date.now() });
    return result;
  }
  // POST /checks verifies the original actor and material settings on replay.
  if (purpose === "part" && replay &&
    (up.status === "attached" || up.status === "consumed" || up.status === "failed")) return result;
  if (up.status !== "initiated") {
    if (up.status !== "completing") forgetResume(key);
    throw new PartUploadError("The upload isn’t ready to continue. Check its status and try again.", 409, "UPLOAD_UNAVAILABLE", true);
  }
  if (!Number.isSafeInteger(up.part_size_bytes) || up.part_size_bytes <= 0 ||
    up.part_count !== Math.ceil(file.size / up.part_size_bytes) || !up.part_urls_complete ||
    !Array.isArray(up.parts) || up.parts.length !== up.part_count) mismatch();
  const dest: UploadDestination = {
    uploadId: up.upload_id, transport: up.transport, apiBase: API_BASE, appOrigin: window.location.origin,
    storageOrigin: init.headers.get("X-ScaleCAD-Upload-Origin"), orgId: owner.orgId, purpose, filename: file.name,
  };
  let providerObject: string | null = null;
  function target(raw: string, n: number) {
    const url = partTarget(raw, n, dest);
    if (!url) mismatch();
    if (dest.transport === "s3") {
      const parsed = new URL(url);
      const object = JSON.stringify([parsed.pathname, parsed.searchParams.get("uploadId")]);
      if (providerObject && providerObject !== object) mismatch();
      providerObject = object;
    }
    return url;
  }
  const queue = up.parts.map((part, i) => {
    if (part?.part_number !== i + 1) mismatch();
    return { n: i + 1, url: target(part.url, i + 1) };
  });
  writeResume({ ...record, intent, uploadId: up.upload_id, savedAt: Date.now() });

  const got = await workspaceFetchRequired(`${API_BASE}/uploads/${up.upload_id}/parts`, { cache: "no-store", signal });
  if (!got.ok) throw await problem(got, "The upload’s received parts couldn’t be confirmed. Try again.");
  const body = await got.json();
  if (body?.direct_upload_id !== up.upload_id || body.status !== "initiated" || body.part_count !== up.part_count ||
    body.part_size_bytes !== up.part_size_bytes || !Array.isArray(body.parts)) mismatch();
  const etags = new Map<number, string>();
  let done = 0;
  for (const p of body.parts) {
    const n = p?.part_number;
    if (!Number.isInteger(n) || n < 1 || n > up.part_count || etags.has(n) || typeof p.etag !== "string" || !p.etag) mismatch();
    const [a, b] = partRange(n, up.part_size_bytes, file.size);
    if (p.size_bytes !== b - a) mismatch();
    etags.set(n, p.etag);
    done += b - a;
  }
  const resumed = etags.size;
  const report = () => onProgress?.({ phase: "uploading", done, total: file.size, resumed });
  report();

  const cancel = new AbortController();
  const transfer = signal ? AbortSignal.any([signal, cancel.signal]) : cancel.signal;
  const stop = () => cancel.abort(new PartUploadError("Your workspace changed. Reopen Home.", 409, "workspace_changed", false));
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { n } = next;
      if (etags.has(n)) continue;
      const [a, b] = partRange(n, up.part_size_bytes, file.size);
      let url = next.url;
      for (let attempt = 1; ; attempt++) {
        try {
          const etag = await putPart(url, file.slice(a, b), up.transport === "relay", transfer);
          etags.set(n, etag);
          done += b - a;
          report();
          break;
        } catch (e) {
          if (!(e instanceof PartUploadError) || !e.retryable || attempt >= TRIES) throw e;
          await sleep(backoffMs(attempt), transfer);
          if (e.status === 403 && up.transport === "s3") url = target(await freshUrl(up.upload_id, n, transfer), n);
        }
      }
    }
  };
  window.addEventListener(WORKSPACE_CHANGED, stop);
  try {
    await Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length) }, worker));
    transfer.throwIfAborted();
  } finally {
    window.removeEventListener(WORKSPACE_CHANGED, stop);
    cancel.abort();
  }

  onProgress?.({ phase: "finishing", done: file.size, total: file.size, resumed });
  const parts = [...etags.entries()].sort((x, y) => x[0] - y[0]).map(([part_number, etag]) => ({ part_number, etag }));
  for (let attempt = 1; ; attempt++) {
    const res = await workspaceFetchRequired(`${API_BASE}/uploads/${encodeURIComponent(up.upload_id)}/complete`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ parts }),
      signal,
    });
    if (res.ok) {
      const receipt = await res.json();
      checkReceipt(receipt, file, purpose, sha256, up.upload_id);
      if (receipt.status !== "completed") mismatch();
      return result;
    }
    const err = await problem(res, "The upload didn't finish.");
    if (!err.retryable || attempt >= TRIES) throw err;
    await sleep(backoffMs(attempt), signal);
  }
}
