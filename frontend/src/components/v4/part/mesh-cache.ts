import { workspaceFetchRequired } from "../../../lib/workspace-binding.ts";
import { API_BASE } from "../../../lib/api-base.ts";

/**
 * Old clients stored names and 3D previews in one IndexedDB shared by every
 * workspace on this device. Never open it, including when deletion is blocked
 * by an older tab. The next app visit tries again.
 */
export function retireLegacyPreviews(): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const request = indexedDB.deleteDatabase("scalecad-part-previews");
      request.onsuccess = () => resolve(true);
      request.onerror = request.onblocked = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

/** Is the exact uploaded file kept in the active organization? A failed check is unknown. */
export async function fetchSourceKept(key: string): Promise<boolean | null> {
  try {
    const res = await workspaceFetchRequired(`${API_BASE}/parts/${encodeURIComponent(key)}/source-status`, { cache: "no-store" });
    if (res.status === 404) return false;
    if (!res.ok) return null;
    const body = await res.json();
    return body?.mesh_hash === key.toLowerCase() && typeof body.kept === "boolean" ? body.kept : null;
  } catch {
    return null;
  }
}

export interface PartMesh {
  blob: Blob;
  faceHash: string | null;
  faceSpace: "analysis" | "preview";
  origin: "stored";
}

export type MeshResult = { mesh: PartMesh | null; kept: boolean | null; error: string | null };

/** Share only the server build in progress. Every caller checks access first. */
type Build = { readers: number; preview?: Promise<MeshResult> };
const builds = new Map<string, Build>();

export function forgetPreviews(keys?: readonly string[]) {
  if (keys) for (const key of keys) builds.delete(key);
  else builds.clear();
  void retireLegacyPreviews();
}

export async function loadStoredPreview(
  key: string,
  build: (key: string) => Promise<MeshResult>,
  onKept?: (kept: boolean | null) => void,
): Promise<MeshResult> {
  const request: Build = builds.get(key) ?? { readers: 0 };
  builds.set(key, request);
  request.readers += 1;
  const cancelled = { mesh: null, kept: null, error: null };
  try {
    const kept = await fetchSourceKept(key);
    if (builds.get(key) !== request) return cancelled;
    onKept?.(kept);
    if (kept !== true) {
      builds.delete(key);
      return { mesh: null, kept, error: null };
    }
    request.preview ??= build(key).finally(() => { request.preview = undefined; });
    const result = await request.preview;
    return builds.get(key) === request ? result : cancelled;
  } finally {
    request.readers -= 1;
    if (!request.readers && builds.get(key) === request) builds.delete(key);
  }
}
