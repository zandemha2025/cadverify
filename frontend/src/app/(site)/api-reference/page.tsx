import type { Metadata } from "next";
import { DocumentPage } from "@/components/site/document-page";
import { apiDocsServed } from "@/lib/api-docs";
import { publicApiOrigin } from "@/lib/public-api";

export const metadata: Metadata = {
  title: "API reference — ScaleCAD",
  robots: { index: false },
  description: "Create a ScaleCAD API key, choose its permissions and connect your tools to check parts or read cost records.",
  alternates: { canonical: "/api-reference" },
};

export const dynamic = "force-dynamic";

export default async function Page() {
  const origin = publicApiOrigin();
  const docs = origin !== null && (await apiDocsServed());
  return (
    <DocumentPage
      label="API reference"
      title="API reference"
      intro="Use the API to check parts and read cost records from your own tools. To create a key, go to Account and open API and keys."
      sections={[
        {
          id: "keys",
          title: "What a key can do",
          body: "A key works in the organization where you created it. Its permissions depend on the access you selected and your current role.",
          bullets: [
            "New keys start with read-only access. Use GET to read records. HEAD and OPTIONS are also allowed. Other methods return 403 api_key_read_only.",
            "Members and admins can create read-and-write keys to run part checks or update records their role allows them to change.",
            "Viewers always have read-only access, even if they created the key in a different role.",
            "You must sign in to the web app to delete an organization or account.",
          ],
        },
        {
          id: "access",
          title: "When a key stops working",
          body: "An organization admin can review and revoke any key in the organization. A key also stops working when its owner leaves the organization or their account is disabled.",
          bullets: [
            "If another organization is active on your account, switch back to the one that issued the key to resolve 403 api_key_org_mismatch.",
            "Choose an expiry of 30, 90 or 365 days, or no expiry. If you get 401 api_key_expired, the response includes the date the key expired.",
            "If you get 403 api_key_two_step_required, set up two-step sign-in for the key owner. People who use the organization’s single sign-on are exempt.",
          ],
        },
        {
          id: "routes",
          title: "Endpoints to start with",
          body: `Send requests to ${origin ?? "the API address shown under API and keys once configured"}. Include your full key in the Authorization header. Part checks need read-and-write access. Reading cost records only requires read access.`,
          code: [
            "Authorization: Bearer cv_live_…",
            "",
            "POST /api/v1/validate             Check a part",
            "POST /api/v1/validate/cost        Check a part and estimate its cost",
            "GET  /api/v1/cost-decisions       List cost records",
            "GET  /api/v1/cost-decisions/{id}  Read one cost record",
          ].join("\n"),
        },
        {
          id: "limits",
          title: "Limits",
          body: "API checks count toward the key owner’s usage. Where rate limits apply, each key can make 60 requests per hour and 500 per day on the part check endpoints. File size limits depend on your installation.",
          bullets: [
            "Check X-RateLimit-Limit, X-RateLimit-Remaining and X-RateLimit-Reset for your current allowance.",
            "If a request returns 429, wait for the interval in Retry-After before trying again.",
          ],
        },
        {
          id: "fusion",
          title: "Testing a saved Fusion revision",
          body: "This local experiment checks a saved revision before uploading a STEP file to a test workspace. It requires a temporary API key. The earlier ZIP package does not include this workflow.",
          href: "/api-reference/fusion",
          link: "Read the experiment guide",
        },
        ...(docs ? [{
          id: "console",
          title: "All endpoints",
          body: "The interactive console shows the requests and responses available on this installation.",
          href: "/scalar",
          link: "Open API console",
        }] : []),
      ]}
    />
  );
}
