/** Public pilot-intake bridge with signed client-IP forwarding. */
import { NextResponse } from "next/server";
import { backendUrl } from "@/lib/api-base";
import { signedAuthProxyHeaders } from "@/lib/auth-proxy";
import { pilotSettings } from "@/lib/public-signup";

export const dynamic = "force-dynamic";

const DEPLOYMENTS = new Set(["undecided", "cloud", "vpc", "air-gapped"]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function message(status: number, text: string) {
  return NextResponse.json(
    { detail: { message: text } },
    { status, headers: { "cache-control": "no-store" } },
  );
}

export async function GET() {
  const settings = pilotSettings(
    process.env.RELEASE,
    process.env.TURNSTILE_SITE_KEY,
    process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY,
  );
  if (!settings) return message(503, "Online intake is temporarily unavailable. Please retry later.");
  return NextResponse.json(settings, { headers: { "cache-control": "no-store" } });
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return message(400, "Check your request and try again.");
  const requestId = body.requestId;
  const email = body.email;
  const company = body.company;
  const what = body.what;
  const deployment = body.deployment;
  const turnstileToken = body.turnstileToken;
  const website = body.website;
  if (
    typeof requestId !== "string" || !UUID_RE.test(requestId) ||
    typeof email !== "string" || email.length < 3 || email.length > 320 ||
    typeof company !== "string" || company.trim().length < 1 || company.length > 160 ||
    typeof what !== "string" || what.trim().length < 1 || what.length > 2000 ||
    typeof deployment !== "string" || !DEPLOYMENTS.has(deployment) ||
    (turnstileToken !== null && turnstileToken !== undefined &&
      (typeof turnstileToken !== "string" || turnstileToken.length > 4096)) ||
    typeof website !== "string" || website.length > 200
  ) {
    return message(400, "Complete every required field, then try again.");
  }

  const backendPath = "/auth/pilot-request";
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...signedAuthProxyHeaders(req, backendPath),
  };
  const userAgent = req.headers.get("user-agent");
  if (userAgent) headers["user-agent"] = userAgent.slice(0, 500);

  try {
    const res = await fetch(backendUrl(backendPath), {
      method: "POST",
      headers,
      body: JSON.stringify({
        request_id: requestId,
        email,
        company,
        what,
        deployment,
        turnstile_token: turnstileToken || null,
        website,
      }),
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({}));
    return NextResponse.json(data, {
      status: res.status,
      headers: { "cache-control": "no-store" },
    });
  } catch {
    return message(503, "Could not reach online intake. Please retry later.");
  }
}
