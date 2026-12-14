"use server";
import { getSessionToken } from "@/lib/session";
import { backendUrl } from "@/lib/api-base";

async function authed(path: string, init?: RequestInit) {
  const dash = await getSessionToken();
  if (!dash) return new Response(null, { status: 401 });
  return fetch(backendUrl(path), {
    ...init,
    headers: { ...(init?.headers || {}), Cookie: `dash_session=${dash}` },
    cache: "no-store",
  });
}

export async function listKeys() {
  const r = await authed("/api/v1/keys");
  if (!r.ok) throw new Error("list failed");
  return r.json();
}
