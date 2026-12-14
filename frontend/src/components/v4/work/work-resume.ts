import { API_BASE } from "../../../lib/api-base.ts";
import { workspaceFetchRequired } from "../../../lib/workspace-binding.ts";

/** Previews, filenames and destinations must come from the active workspace.
 * Older clients saved whole rows. Recover only their opaque server IDs. */
export function rememberedKeys(value: unknown): Set<string> {
  const keys = new Set<string>();
  if (Array.isArray(value)) {
    for (const entry of value) {
      const key = typeof entry === "string" ? entry : entry?.key;
      if (typeof key === "string" && /^(?:stored|catalog):[A-Za-z0-9_-]{1,128}$/.test(key)) keys.add(key);
    }
  }
  return keys;
}

/** A resume record can belong to a different account on this browser.
 * Ask the organization-scoped upload API before even showing the filename. */
export async function pausedUpload(uploadId: string, signal?: AbortSignal): Promise<{ name: string; batch: boolean } | null> {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uploadId)) return null;
  try {
    const response = await workspaceFetchRequired(`${API_BASE}/uploads/${uploadId}`, { cache: "no-store", signal });
    if (!response.ok) return null;
    const upload = await response.json();
    if (upload?.direct_upload_id !== uploadId || !["initiated", "completing", "completed"].includes(upload.status)) return null;
    if (upload.purpose !== "part" && upload.purpose !== "batch_zip") return null;
    if (typeof upload.filename !== "string" || !upload.filename.trim()) return null;
    return { name: upload.filename, batch: upload.purpose === "batch_zip" };
  } catch {
    return null;
  }
}

/** Price work leads to one saved record. Other jobs own their page and its children. */
export function showWork(href: string, pathname: string, records: readonly string[]): boolean {
  const [path, query] = href.split("?");
  if (path !== pathname && !pathname.startsWith(`${path}/`)) return true;
  const record = new URLSearchParams(query).get("record");
  return !!record && (path !== pathname || records.length !== 1 || records[0] !== record);
}
