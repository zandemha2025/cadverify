import { AUTH_HOME } from "@/lib/auth-landing";
import { conflictingSessions, SESSION_CONFLICT } from "@/lib/session-cookie";

// The API owns /auth/* on shared hosts. The selected workspace verifies the session.
export function GET(request: Request) {
  if (conflictingSessions(request.headers.get("cookie"))) {
    return new Response(SESSION_CONFLICT, {
      status: 409,
      headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
    });
  }
  return new Response(null, {
    status: 303,
    headers: {
      Location: AUTH_HOME,
      "Cache-Control": "no-store",
    },
  });
}
