import { UI_V4 } from "@/lib/ui-v4-flag";
import { VERIFY_UI } from "@/lib/verify-flag";

// The API owns /auth/* on shared hosts. The selected workspace verifies the session.
export function GET() {
  return new Response(null, {
    status: 303,
    headers: {
      Location: UI_V4 ? "/app" : VERIFY_UI ? "/verify" : "/history",
      "Cache-Control": "no-store",
    },
  });
}
