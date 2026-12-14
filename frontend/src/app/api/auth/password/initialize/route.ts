/** Set or change a password, rotating the first-party session on success. */
import { NextResponse } from "next/server";
import { backendUrl } from "@/lib/api-base";
import { getSessionToken, setSession } from "@/lib/session";
import { signedAuthProxyHeaders } from "@/lib/auth-proxy";
import { crossSiteRefusal } from "@/lib/same-origin-request";
import { ACCOUNT_HEADER, WORKSPACE_HEADER } from "@/lib/workspace-binding";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const crossSite = crossSiteRefusal(req);
  if (crossSite) return crossSite;
  const session = await getSessionToken();
  if (!session) {
    return NextResponse.json(
      { detail: { message: "Sign in before changing your password." } },
      { status: 401, headers: { "cache-control": "no-store" } },
    );
  }
  const body = await req.json().catch(() => ({}));
  try {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      Cookie: `dash_session=${session}`,
      ...signedAuthProxyHeaders(req, "/auth/password/initialize"),
    };
    for (const name of [ACCOUNT_HEADER, WORKSPACE_HEADER]) {
      const value = req.headers.get(name);
      if (value !== null) headers[name] = value;
    }
    const res = await fetch(backendUrl("/auth/password/initialize"), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(55_000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      session?: unknown;
      challenge?: unknown;
      detail?: unknown;
    };
    if (!res.ok) {
      if (data && typeof data === "object") {
        delete data.session;
        delete data.challenge;
      }
      const changed = res.status === 409 && res.headers.get("x-scalecad-workspace-changed") === "1";
      return NextResponse.json(data, {
        status: res.status,
        headers: { "cache-control": "no-store", ...(changed ? { "x-scalecad-workspace-changed": "1" } : {}) },
      });
    }
    if (typeof data.session !== "string" || data.session.length < 32) {
      return NextResponse.json(
        { detail: { message: "Could not rotate the secure session." } },
        { status: 502, headers: { "cache-control": "no-store" } },
      );
    }
    await setSession(data.session);
    return NextResponse.json(
      { ok: true },
      { headers: { "cache-control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { detail: { message: "Could not configure the password." } },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }
}
