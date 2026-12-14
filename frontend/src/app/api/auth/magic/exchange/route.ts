/**
 * Consume a one-time email token server-to-server, then set the first-party
 * dashboard session cookie. Keep session and challenge values out of the body.
 */
import { NextResponse } from "next/server";
import { backendUrl } from "@/lib/api-base";
import { AUTH_HOME } from "@/lib/auth-landing";
import { signedAuthProxyHeaders } from "@/lib/auth-proxy";
import { setSession } from "@/lib/session";
import { crossSiteRefusal } from "@/lib/same-origin-request";
import { isChallenge, isPurpose, setTwoStepChallenge } from "@/lib/two-step-cookie";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const crossSite = crossSiteRefusal(req);
  if (crossSite) return crossSite;
  const body = (await req.json().catch(() => ({}))) as { token?: unknown } | null;
  if (
    typeof body?.token !== "string" ||
    body.token.length < 32 ||
    body.token.length > 4096
  ) {
    return NextResponse.json(
      { detail: { message: "Magic link invalid or expired." } },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }

  const backendPath = "/auth/magic/exchange";
  try {
    const res = await fetch(backendUrl(backendPath), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...signedAuthProxyHeaders(req, backendPath),
      },
      body: JSON.stringify({ token: body.token }),
      cache: "no-store",
      signal: AbortSignal.timeout(55_000),
    });
    if (!res.ok) {
      const message = res.status === 429
        ? "Too many attempts. Wait a moment and try again."
        : res.status >= 500
          ? "Sign-in is temporarily unavailable. Please try again."
          : res.status === 403
            ? "This account can’t sign in with an email link. Contact your administrator."
            : "The link is invalid or expired. Request a new link.";
      return NextResponse.json(
        { detail: { message } },
        { status: res.status, headers: { "cache-control": "no-store" } },
      );
    }
    const data = (await res.json().catch(() => null)) as {
      session?: unknown;
      two_step?: unknown;
      challenge?: unknown;
    } | null;
    // A mixed or incomplete response must never bypass the code check.
    if (data && typeof data === "object" && !("session" in data) && isPurpose(data.two_step) && isChallenge(data.challenge)) {
      await setTwoStepChallenge(data.challenge);
      return NextResponse.json(
        { two_step: data.two_step, redirect: "/login/two-step" },
        { headers: { "cache-control": "no-store" } },
      );
    }
    if (!data || typeof data.session !== "string" || data.session.length < 32 ||
        data.session.length > 4096 || "two_step" in data || "challenge" in data) {
      return NextResponse.json(
        { detail: { message: "Could not establish a secure session." } },
        { status: 502, headers: { "cache-control": "no-store" } },
      );
    }

    await setSession(data.session);
    return NextResponse.json(
      { redirect: AUTH_HOME },
      { headers: { "cache-control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { detail: { message: "Could not establish a secure session." } },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }
}
