import { AUTH_HOME } from "@/lib/auth-landing";

// The API owns /auth/* on shared hosts. The selected workspace verifies the session.
export function GET() {
  return new Response(null, {
    status: 303,
    headers: {
      Location: AUTH_HOME,
      "Cache-Control": "no-store",
    },
  });
}
