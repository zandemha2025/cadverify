import { browserWorkspace, workspaceFetchRequired } from "../../../lib/workspace-binding.ts";

/** A direct download link only sends the session cookie, which another tab can change. */
export async function workspaceFile(url: string, fallback: string) {
  const res = await workspaceFetchRequired(url, { cache: "no-store", redirect: "error" });
  if (!res.ok) throw new Error(`The download failed (${res.status}).`);
  const blob = await res.blob();
  if (!browserWorkspace.identity()) throw new Error("Your workspace changed. Reopen Home.");
  const name = /filename="([^"\\/]+)"/i.exec(res.headers.get("content-disposition") ?? "")?.[1];
  return { blob, name: name || fallback };
}
