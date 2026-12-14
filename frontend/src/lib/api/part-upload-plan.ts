/**
 * The pure parts of a resumable part upload (lib/api/part-upload.ts): the
 * browser-side identity of a file, the byte range of each part, where a part
 * goes, and when to retry. No DOM, no fetch (node --test).
 */
export const LEGACY_RESUME_PREFIX = "scalecad.upload.v1:";
export const RESUME_PREFIX = "scalecad.upload.v2:";
export const RESUME_TTL_MS = 23 * 60 * 60 * 1000;

export type UploadOwner = { userId: number; orgId: string };
export type UploadPurpose = "part" | "batch_zip";
export type ZipIntent = { manifest?: File | null } & (
  | { kind: "batch"; concurrencyLimit?: number; webhook: boolean }
  | { kind: "catalog"; quantity?: number | null; materialClass?: string }
);

export function resumeScope(owner: UploadOwner): string {
  return RESUME_PREFIX + JSON.stringify([owner.userId, owner.orgId]) + ":";
}

/** Match the original request and the bytes just read, even for two identically named exports. */
export function resumeKey(file: Pick<File, "name" | "size" | "type" | "lastModified">, owner: UploadOwner, purpose: UploadPurpose, sha256: string, job?: ZipIntent["kind"]): string {
  return resumeScope(owner) + JSON.stringify([purpose, job, file.name, file.size, file.type, file.lastModified, sha256]);
}

/** Byte range of one part (1-based), as the server sliced the file. */
export function partRange(partNumber: number, partSize: number, total: number): [number, number] {
  const start = (partNumber - 1) * partSize;
  return [start, Math.min(total, start + partSize)];
}

export interface UploadDestination {
  uploadId: string;
  transport: "relay" | "s3" | null;
  apiBase: string;
  appOrigin: string;
  storageOrigin: string | null;
  orgId: string;
  purpose: UploadPurpose;
  filename: string;
}

/** The API issues one exact relay path or a signed URL for the upload's storage object. */
export function partTarget(raw: string, part: number, dest: UploadDestination): string | null {
  const path = `/uploads/${dest.uploadId}/parts/${part}`;
  if (dest.transport === "relay") return raw === "/api/v1" + path ? dest.apiBase + path : null;
  if (dest.transport !== "s3" || !dest.storageOrigin || dest.storageOrigin === dest.appOrigin) return null;
  try {
    const url = new URL(raw);
    if (url.origin !== dest.storageOrigin || url.username || url.password || url.hash) return null;
    const loopback = ["localhost", "127.0.0.1", "[::1]"];
    const local = loopback.includes(new URL(dest.appOrigin).hostname) && loopback.includes(url.hostname);
    if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return null;
    const suffix = /\.(?:(?:stl|step|stp|igs|iges)(?:\.gz)?|zip)$/.exec(dest.filename.toLowerCase());
    if (!suffix) return null;
    const name = dest.purpose === "part" ? "part" + suffix[0] : "batch.zip";
    if (!url.pathname.endsWith(`/incoming/${dest.orgId}/${dest.uploadId}/${name}`)) return null;
    const q = url.searchParams;
    if (q.getAll("partNumber").length !== 1 || q.get("partNumber") !== String(part)) return null;
    if (q.getAll("uploadId").length !== 1 || !q.get("uploadId")) return null;
    return q.get("X-Amz-Signature") || q.get("Signature") ? raw : null;
  } catch {
    return null;
  }
}

/** Wait before retry ``attempt`` (1-based): 1 s, 2 s, 4 s, 8 s ... with jitter, capped at 20 s. */
export function backoffMs(attempt: number, rand: () => number = Math.random): number {
  return Math.min(20_000, 1000 * 2 ** (attempt - 1)) * (0.75 + rand() * 0.5);
}

/** Whether a failed part PUT is worth trying again. */
export function retryableStatus(status: number): boolean {
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

export interface ResumeRecord {
  key: string;
  idem: string;
  sha256: string;
  intent?: string;
  uploadId: string | null;
  name: string;
  size: number;
  savedAt: number;
}

export function freshRecord(r: ResumeRecord | null, now: number = Date.now()): ResumeRecord | null {
  return r && Number.isFinite(r.savedAt) && r.savedAt <= now && now - r.savedAt < RESUME_TTL_MS ? r : null;
}

