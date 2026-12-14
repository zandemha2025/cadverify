import { UI_V4 } from "@/lib/ui-v4-flag";
import { VERIFY_UI } from "@/lib/verify-flag";

// The provider sets the session. The selected workspace verifies it on arrival.
export function GET() {
  return new Response(null, {
    status: 303,
    headers: {
      Location: UI_V4 ? "/app" : VERIFY_UI ? "/verify" : "/history",
      "Cache-Control": "no-store",
    },
  });
}
