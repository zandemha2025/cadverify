/** A refused file can wait for review by this account in this workspace. */
import { FORM_MAX_BYTES } from "./upload-limit.ts";

export const PENDING_PART_TTL_MS = 2 * 60 * 60 * 1000;
export const PENDING_PART_MAX_BYTES = FORM_MAX_BYTES;

export type PendingPartOwner = { userId: number; orgId: string };
export type PendingPartRecord = PendingPartOwner & {
  file: Blob;
  name: string;
  type: string;
  lastModified: number;
  savedAt: number;
};
type Operation = { kind: "hold"; record: PendingPartRecord } | { kind: "peek" | "take"; owner: PendingPartOwner };
export type PendingPartStore = (op: Operation, now?: number) => Promise<PendingPartRecord | null>;

function validOwner(owner: PendingPartOwner | null): owner is PendingPartOwner {
  return !!owner && Number.isSafeInteger(owner.userId) && owner.userId > 0 &&
    typeof owner.orgId === "string" && /^[A-Za-z0-9_-]+$/.test(owner.orgId);
}

function current(value: unknown, now: number): value is PendingPartRecord {
  if (!value || typeof value !== "object" || "email" in value) return false;
  const r = value as PendingPartRecord;
  return validOwner(r) && Number.isSafeInteger(r.savedAt) && r.savedAt >= 0 &&
    r.savedAt <= now && now - r.savedAt < PENDING_PART_TTL_MS &&
    r.file instanceof Blob && r.file.size > 0 && r.file.size <= PENDING_PART_MAX_BYTES &&
    typeof r.name === "string" && !!r.name.trim() && !r.name.includes("\0") &&
    r.type === r.file.type && Number.isSafeInteger(r.lastModified) &&
    (!(r.file instanceof File) || (r.file.name === r.name && r.file.lastModified === r.lastModified));
}

export async function holdPendingPart(store: PendingPartStore, file: File, owner: PendingPartOwner | null, now?: number): Promise<boolean> {
  if (!validOwner(owner) || !(file instanceof File)) return false;
  const savedAt = now ?? Date.now();
  const record = {
    userId: owner.userId, orgId: owner.orgId, savedAt,
    file, name: file.name, type: file.type, lastModified: file.lastModified,
  };
  if (!current(record, savedAt)) return false;
  try {
    return !!(await store({ kind: "hold", record }, now));
  } catch {
    return false;
  }
}

export async function peekPendingPartFor(store: PendingPartStore, owner: PendingPartOwner | null, now?: number) {
  if (!validOwner(owner)) return null;
  try {
    const record = await store({ kind: "peek", owner }, now);
    return record ? { name: record.name } : null;
  } catch {
    return null;
  }
}

/** Opening the review consumes the saved copy. The user still chooses whether to check it. */
export async function takePendingPart(store: PendingPartStore, owner: PendingPartOwner | null, now?: number): Promise<File | null> {
  if (!validOwner(owner)) return null;
  try {
    const record = await store({ kind: "take", owner }, now);
    return record && new File([record.file], record.name, { type: record.type, lastModified: record.lastModified });
  } catch {
    return null;
  }
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("scalecad-pending-part", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("parts");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** One read-write transaction serializes simultaneous takes across tabs.
 * Sweep expired, malformed and old email-only records on every access. */
export function browserPendingPartStore(): PendingPartStore {
  return async (op, now) => {
    const { userId, orgId } = op.kind === "hold" ? op.record : op.owner;
    const db = await open();
    try {
      return await new Promise<PendingPartRecord | null>((resolve, reject) => {
        const transaction = db.transaction("parts", "readwrite");
        const store = transaction.objectStore("parts");
        let found: PendingPartRecord | null = null;
        transaction.onabort = () => reject(transaction.error);
        transaction.oncomplete = () => resolve(found);
        if (op.kind === "hold") store.put(op.record, [userId, orgId]);
        const cursor = store.openCursor();
        cursor.onsuccess = () => {
          const row = cursor.result;
          if (!row) return;
          const { key, value } = row;
          if (!current(value, now ?? Date.now()) || !Array.isArray(key) || key.length !== 2 ||
              key[0] !== value.userId || key[1] !== value.orgId) {
            row.delete();
          } else if (value.userId === userId && value.orgId === orgId) {
            found = value;
            if (op.kind === "take") row.delete();
          }
          row.continue();
        };
      });
    } finally {
      db.close();
    }
  };
}
