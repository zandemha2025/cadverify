/**
 * Hold a part someone dropped before signing in, so it checks itself the
 * moment the email link signs them in (same browser). Stored in IndexedDB
 * (Files survive structured clone), keyed to the normalized sign-in email so
 * a different account on a shared browser never receives it, and dropped
 * after a short window either way.
 */

import { FORM_MAX_BYTES } from "./upload-limit.ts";

export const PENDING_PART_TTL_MS = 2 * 60 * 60 * 1000;
// Held in this browser over sign-in: a web request's size, not a big file's.
export const PENDING_PART_MAX_BYTES = FORM_MAX_BYTES;

export type PendingPartRecord = {
  file: Blob;
  name: string;
  type: string;
  lastModified: number;
  email: string;
  savedAt: number;
  attempt?: string;
};

/** The storage seam: IndexedDB in browsers, a Map in tests. */
export interface PendingPartStore {
  get(now?: number): Promise<PendingPartRecord | undefined>;
  /** Records with an attempt stay private until publish. Signed-in uploads need no attempt. */
  set(record: PendingPartRecord): Promise<void>;
  /** Promote the staged file and delete its temporary copy in one transaction. */
  publish(attempt: string, now: number): Promise<boolean>;
  /** Without an attempt, take the accepted file. Otherwise discard only this attempt. */
  consume(attempt?: string): Promise<PendingPartRecord | undefined>;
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

export async function holdPendingPart(store: PendingPartStore, file: File, email: string, now = Date.now(), attempt?: string): Promise<boolean> {
  if (!file.size || file.size > PENDING_PART_MAX_BYTES || !email.includes("@")) return false;
  try {
    await store.set({
      file,
      name: file.name,
      type: file.type,
      lastModified: file.lastModified,
      email: normalizeEmail(email),
      savedAt: now,
      attempt,
    });
    return true;
  } catch {
    return false;
  }
}

export class PartStorageError extends Error {}

/** One form, including its password and email-link buttons, owns one submission.
 * On success stay locked through the redirect or until the user changes email. */
export function createPartSubmission(store = browserPendingPartStore()) {
  type Submission = { attempt?: string };
  let current: Submission | null = null;

  async function discard(attempt?: string) {
    if (!attempt) return;
    try {
      await store.consume(attempt);
    } catch {
      throw new PartStorageError("This browser couldn’t clear the saved file. Please try again.");
    }
  }

  return {
    get active() { return current !== null; },
    async reset() {
      const previous = current;
      await discard(previous?.attempt);
      if (current === previous) current = null;
    },
    async post(file: File | null, email: string, send: () => Promise<Response>) {
      if (current) return;
      // A late response after reset must never publish or unlock a new submission.
      const submission: Submission = {};
      current = submission;
      let accepted = false;
      try {
        if (file) {
          const id = crypto.randomUUID();
          if (!await holdPendingPart(store, file, email, Date.now(), id)) {
            throw new PartStorageError("This browser couldn’t save your file. Try again or remove it and add it after signing in.");
          }
          submission.attempt = id;
          if (current !== submission) return;
        }
        const response = await send();
        if (current !== submission) return;
        accepted = response.ok;
        if (accepted && submission.attempt) {
          const published = await store.publish(submission.attempt, Date.now()).catch(() => false);
          if (current !== submission) return;
          if (!published) {
            // The account already exists even if cleanup is blocked.
            await discard(submission.attempt).catch(() => { /* expired stages are purged on access */ });
            if (current === submission) current = null;
            throw new PartStorageError("Your account request succeeded, but this browser couldn’t keep your file. Sign in and choose it again in your workspace.");
          }
        }
        return response;
      } finally {
        if (!accepted) {
          try { await discard(submission.attempt); }
          finally { if (current === submission) current = null; }
        }
      }
    },
  };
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
const stageKey = (attempt: string) => `stage:${attempt}`;

/** A closed tab may never finish its sign-in. Remove stale copies on the next lookup or save. */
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
        const put = store.put(record, record.attempt ? stageKey(record.attempt) : KEY);
        purgeExpired(store, record.savedAt);
        return put;
      });
    },
    publish: async (attempt, now) => {
      let published = false;
      await run((store) => {
        const key = stageKey(attempt);
        const req = store.get(key) as IDBRequest<PendingPartRecord | undefined>;
        req.onsuccess = () => {
          const record = req.result;
          if (record?.attempt === attempt && now - record.savedAt <= PENDING_PART_TTL_MS) {
            store.put(record, KEY);
            published = true;
          }
          store.delete(key);
        };
        return req;
      });
      return published;
    },
    consume: async (attempt) => {
      const record = await run((store) => {
        if (attempt) store.delete(stageKey(attempt));
        const req = store.get(KEY) as IDBRequest<PendingPartRecord | undefined>;
        req.onsuccess = () => {
          if (req.result && (!attempt || req.result.attempt === attempt)) store.delete(KEY);
        };
        return req;
      });
      return !attempt || record?.attempt === attempt ? record : undefined;
    },
  };
}
