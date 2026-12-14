/** Keep a signed-in user's file during a verification or billing step.
 * The store still reads files accepted before the account-first rollout. */
import { FORM_MAX_BYTES } from "./upload-limit.ts";

export const PENDING_PART_TTL_MS = 2 * 60 * 60 * 1000;
// Only small files can wait in this browser.
export const PENDING_PART_MAX_BYTES = FORM_MAX_BYTES;

export type PendingPartRecord = {
  file: Blob;
  name: string;
  type: string;
  lastModified: number;
  email: string;
  savedAt: number;
};

/** The storage seam: IndexedDB in browsers, a Map in tests. */
export interface PendingPartStore {
  get(now?: number): Promise<PendingPartRecord | undefined>;
  set(record: PendingPartRecord): Promise<void>;
  consume(): Promise<PendingPartRecord | undefined>;
}

/** Mirrors backend normalize_email: lowercase, strip +tags, Gmail dots. */
export function normalizeEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1) return email.trim().toLowerCase();
  let local = email.slice(0, at).trim().toLowerCase();
  const domain = email.slice(at + 1).trim().toLowerCase();
  local = local.split("+", 1)[0];
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  return `${local}@${domain}`;
}

export async function holdPendingPart(store: PendingPartStore, file: File, email: string, now = Date.now()): Promise<boolean> {
  if (!file.size || file.size > PENDING_PART_MAX_BYTES || !email.includes("@")) return false;
  try {
    await store.set({
      file,
      name: file.name,
      type: file.type,
      lastModified: file.lastModified,
      email: normalizeEmail(email),
      savedAt: now,
    });
    return true;
  } catch {
    return false;
  }
}

/** Read without consuming: lets a page say which file is waiting. */
export async function peekPendingPart(store: PendingPartStore, now = Date.now()): Promise<{ name: string; email: string } | null> {
  try {
    const record = await store.get(now);
    if (!record || now - record.savedAt > PENDING_PART_TTL_MS) return null;
    return { name: record.name, email: record.email };
  } catch {
    return null;
  }
}

/** Preview only the signed-in account's file while it waits for a phone check. */
export async function peekPendingPartFor(store: PendingPartStore, email: string, now = Date.now()) {
  const pending = await peekPendingPart(store, now);
  return pending?.email === normalizeEmail(email) ? pending : null;
}

/** Do not hand the part to the checker until deletion has committed. */
export async function takePendingPart(store: PendingPartStore, accountEmail: string, now = Date.now()): Promise<File | null> {
  try {
    const record = await store.consume();
    if (!record || now - record.savedAt > PENDING_PART_TTL_MS) return null;
    if (record.email !== normalizeEmail(accountEmail)) return null;
    return new File([record.file], record.name, { type: record.type, lastModified: record.lastModified });
  } catch {
    return null;
  }
}

const DB_NAME = "scalecad-pending-part";
const STORE = "parts";
const KEY = "pending";

/** Remove stale copies on the next lookup or save. */
function purgeExpired(store: IDBObjectStore, now: number) {
  const cursor = store.openCursor();
  cursor.onsuccess = () => {
    const row = cursor.result;
    if (!row) return;
    if (now - row.value.savedAt > PENDING_PART_TTL_MS) row.delete();
    row.continue();
  };
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** IndexedDB-backed store. Rejects where IndexedDB is unavailable (private
 * modes, old browsers); callers then simply ask for the file again. */
export function browserPendingPartStore(): PendingPartStore {
  const open = (): Promise<IDBDatabase> => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    return request(req);
  };
  const run = async <T>(body: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open();
    try {
      // A put can succeed and then abort at commit, for example on a full disk.
      return await new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(STORE, "readwrite");
        const req = body(transaction.objectStore(STORE));
        transaction.oncomplete = () => resolve(req.result);
        transaction.onabort = () => reject(transaction.error);
      });
    } finally {
      db.close();
    }
  };
  return {
    get: (now = Date.now()) => run((store) => {
      purgeExpired(store, now);
      return store.get(KEY) as IDBRequest<PendingPartRecord | undefined>;
    }),
    set: async (record) => {
      await run((store) => {
        const put = store.put(record, KEY);
        purgeExpired(store, record.savedAt);
        return put;
      });
    },
    consume: () => run((store) => {
      const req = store.get(KEY) as IDBRequest<PendingPartRecord | undefined>;
      req.onsuccess = () => {
        if (req.result) store.delete(KEY);
      };
      return req;
    }),
  };
}
