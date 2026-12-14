/**
 * The public notices and the signed-in Files and data page share these facts.
 * Hosting declarations come from /api/v1/deployment. The code cannot verify
 * the host’s backup schedule or a third party’s handling of copies.
 */

export type Fact = { k: string; v: string };
export type FactSection = { id: string; title: string; short?: string; note?: string; link?: { label: string; href: string }; rows: Fact[] };

export const WORKSPACE_ACCESS = "Everyone in your workspace can see standard saved parts and costs. Controlled parts may need extra permission.";
export const UPLOAD_LINE = `${WORKSPACE_ACCESS} Only upload files you have permission to share. Get approval for restricted files. Share links and packages can include original CAD. ScaleCAD doesn’t train models on your files.`;

export const DATA_PAGE = {
  title: "Your files and data",
  meta: ["Saved to your workspace", "Sharing original CAD requires opting in", "CAD files excluded from model training"],
} as const;

export const REVIEW: FactSection = {
  id: "review",
  title: "Before sharing restricted files",
  short: "Use synthetic parts until your organization approves the data, recipients and deployment.",
  rows: [
    { k: "Until approval", v: "Use only synthetic parts. Keep restricted CAD, file links and supplier prices out of forms and email." },
    { k: "Locations and access", v: "Ask who can access each copy and where it goes, including temporary storage, processing, support, logs and backups. Check the provider, region and key owner for each." },
    { k: "Approval", v: "Agree on the files, purpose, sites, recipients, retention and deletion owner in writing. Check the dates and review again if the scope or deployment changes. Keep real files out while any destination is unresolved." },
  ],
};

// analysis_service.py writes the source and costing mesh independently.
// stored_check_tasks.py can save a GLB. direct_upload_service.py retries cleanup.
// Browser stores use pending-part.ts, api/part-upload-plan.ts and part/mesh-cache.ts.
export const WHERE: FactSection = {
  id: "where",
  title: "Where your files are kept",
  short: "ScaleCAD processes uploads on its servers and saves files and results in your workspace.",
  rows: [
    { k: "Incoming files", v: "Your browser can send large CAD files and batch ZIPs to temporary storage before a check. This can be in a different region from your saved files. Check both locations below." },
    { k: "Saved parts", v: "A check can save the original CAD file and a copy in millimetres for costing. Repairs create a new part and leave the original unchanged." },
    { k: "3D views", v: "The workspace loads saved parts from the server and can keep previews in memory. For large files ScaleCAD can also save a 3D preview in GLB format alongside the part." },
    { k: "Failed checks", v: "A failed check can leave a file name, error details or files already saved. Temporary uploads can remain until cleanup succeeds." },
    { k: "In this browser", v: "If you run out of checks, this browser can save a file with your account and workspace IDs. ScaleCAD can reopen it for up to 2 hours. Expired copies and older files linked by email can remain until the next successful lookup or save." },
    { k: "Large uploads", v: "To resume an upload, the browser stores the file name, size, modification time and fingerprint. Resume details expire after 23 hours. Expired data can remain on the device until cleared." },
    { k: "Older previews", v: "Older versions saved file names and 3D previews in this browser. The workspace tries to remove that cache when you open it. Other tabs can delay removal." },
  ],
};

// auth/org_context.py gives new individual accounts separate workspaces.
// api/part_preview.py, api/cost_decisions.py and cost_decision_service.get_owned
// use the active organization. Platform administrators can query audit logs.
export const WORK_EMAIL_ACCESS = "A work email alone doesn’t give coworkers access.";
export const WHO: FactSection = {
  id: "who",
  title: "Who can see them",
  short: `${WORKSPACE_ACCESS} Share links and quote packages can give others access.`,
  rows: [
    { k: "Your workspace", v: `A new individual account starts with your own workspace. ${WORK_EMAIL_ACCESS} If you use an invitation or company sign-in, check the active workspace before uploading.` },
    { k: "Your organization", v: "Members, including viewers, can open saved parts in 3D and see checks and cost records. Controlled parts can require a separate grant for a specific use and action. Membership in another organization gives no access to this workspace." },
    { k: "Downloads", v: "A quote request can include your CAD file in the package. A part share link can offer the original for download if you select it. Your team can also download repaired copies, Design Studio files and reports." },
    { k: "ScaleCAD staff", v: "Platform administrators can see accounts and audit logs across organizations. Logs can include emails, file names, check results and network addresses. The audit view does not display file contents." },
    { k: "Server operators", v: "People who run the servers can access file storage and the database." },
  ],
};

// ShareOptions in services/share_links.py also accepts an explicit null expiry.
// supplier_links.py checks the package again on each public read. quote_back.py
// accepts unverified responses for eligible part requests.
export const SHARE_LINKS: FactSection = {
  id: "share",
  title: "Share links",
  short: "Anyone with a working link can open it without signing in. Check the contents and end date before sending it.",
  link: { label: "Your share links", href: "/app/account/links" },
  rows: [
    { k: "Checks", v: "Anyone with the link can see the file name, verdicts, findings and measurements without signing in." },
    { k: "Part requests", v: "Recipients see the part name, size, specifications, material, quantity and any note you include. You choose whether to share the cost estimate and the CAD file separately." },
    { k: "Supplier replies", v: "Anyone with an eligible part link can submit a quote. Your organization receives the price and any contact details or notes as an unverified reply." },
    { k: "Quote packages", v: "Recipients can download a package while it meets release requirements. Its contents can include CAD files and estimates selected when the package was built." },
    { k: "End date", v: "The Share dialog defaults to 7 days. You can choose 1 day, 30 days, 90 days or a date up to a year ahead. The API also allows 365 days or no end date." },
    { k: "Switching off", v: "The person who made the link or an organization admin can switch it off in Share links. Recipients keep copies already downloaded." },
  ],
};

// services/part_signature_service.py scopes matches to one organization.
// services/reconstruction_service.py validates remote processing for each job.
export const USE: FactSection = {
  id: "use",
  title: "How your files are used",
  short: "ScaleCAD does not train models on your CAD files. Photo to 3D has a separate option for remote processing.",
  rows: [
    { k: "CAD files", v: "ScaleCAD uses your designs to check, cost, display and repair parts, prepare reports and build the quote requests you choose to share." },
    { k: "Similar parts", v: "ScaleCAD can save 18 shape measurements to find similar parts within your organization." },
    { k: "Model training", v: "ScaleCAD does not use your uploaded CAD files to train models." },
    { k: "Photo to 3D", v: "ScaleCAD stores submitted photos and the mesh it generates. If remote Photo to 3D is enabled, ScaleCAD asks for consent before sending processed images to Replicate." },
  ],
};

export const TRANSIT: FactSection = {
  id: "transit",
  title: "Connections",
  rows: [
    { k: "In transit", v: "When production TLS enforcement is on, ScaleCAD checks database and cache connection settings at startup. Confirm HTTPS and internal connection settings with the operator for this deployment." },
  ],
};

type StorageFacts = { kind: "local" | "s3"; region: string | null; encryption: "sse-kms" | null; s3_compatible: boolean };

/** Older versions of GET /api/v1/deployment describe saved files only. */
export type DeploymentFacts = {
  file_storage: StorageFacts;
  direct_upload_storage?: StorageFacts | null;
  declared: { hosting: string | null; data_region: string | null; encryption_at_rest: string | null; backup_retention_days: number | null };
};

const NOT_STATED = "Not stated for this deployment.";

function declaration(text: string | null | undefined) {
  const value = typeof text === "string" ? text.trim().replace(/[.\s]+$/, "") : "";
  return value ? `${value}.` : NOT_STATED;
}

function fileStorage(store: StorageFacts | null | undefined) {
  if (store?.kind === "local") return "On the server’s own disk.";
  if (store?.kind !== "s3" || typeof store.s3_compatible !== "boolean") return NOT_STATED;
  const service = store.s3_compatible ? "S3-compatible object store" : "Amazon S3";
  const region = !store.s3_compatible && typeof store.region === "string" && store.region.trim() ? store.region.trim() : "not stated";
  const kms = store.encryption === "sse-kms" ? " ScaleCAD requests SSE-KMS when writing to this store." : "";
  return `${service}, region ${region}.${kms}`;
}

export function hostingSection(d: DeploymentFacts | null): FactSection {
  const declared = d?.declared;
  const days = declared?.backup_retention_days;
  return {
    id: "hosting",
    title: "Hosting",
    note: "File storage comes from the application settings. The operator supplies the other details. A storage region alone cannot tell you where every copy lives.",
    rows: [
      { k: "Saved files", v: fileStorage(d?.file_storage) },
      { k: "Temporary uploads", v: fileStorage(d?.direct_upload_storage) },
      { k: "Hosting provider", v: declaration(declared?.hosting) },
      { k: "Data region", v: declaration(declared?.data_region) },
      { k: "Encryption at rest", v: declaration(declared?.encryption_at_rest) },
      { k: "Backups", v: days != null && Number.isInteger(days) && days > 0 && days <= 3650
        ? `The operator reports a retention period of ${days} ${days === 1 ? "day" : "days"}. Confirm the locations and disposal process separately.`
        : NOT_STATED },
    ],
  };
}

// Account sync in services/customer_sync.py runs independently of browser analytics.
export const ACCOUNT: FactSection = {
  id: "account",
  title: "Your account details",
  short: "When customer sync is on, contact details go to Notion independently of your analytics choices.",
  rows: [
    { k: "At sign-up", v: "ScaleCAD uses your email and sign-in method. For password accounts, it stores a password hash. Your browser can also send its time zone." },
    { k: "Phone verification", v: "Some accounts need a phone number for free checks. Twilio sends and checks the code. ScaleCAD stores the verified number to check eligibility." },
    { k: "Customer list", v: "When enabled, ScaleCAD sends account and contact details to Notion for support and follow-up. With analytics on, the website can also collect campaign details and approximate location." },
    { k: "After account deletion", v: "When sync is enabled, ScaleCAD requests removal of contact details and a move to Notion’s trash. An account ID can remain." },
    { k: "Pilot requests", v: "The pilot form records your email, company, workflow and question. It marks deployment as undecided. ScaleCAD also records your network address and browser details. If email delivery is enabled, Resend forwards the request to ScaleCAD." },
  ],
};

export const CHOICES: FactSection = {
  id: "choices",
  title: "Privacy choices",
  short: "This browser remembers separate choices for product analytics, recordings and business visitor identification. All three start off.",
  rows: [
    { k: "Product analytics", v: "PostHog counts page views, clicks, signups, visits to saved results and requests for a pilot. It receives device details, account identifiers and errors with messages removed. It may infer your city, region and country from your connection." },
    { k: "Session recordings", v: "With analytics and recordings on, PostHog can record selected public pages. ScaleCAD masks text and blocks form inputs. It excludes the app." },
    { k: "Business visitor identification", v: "RB2B can match a visit to a company and business contact for sales follow-up." },
    { k: "Changing your choices", v: "Open Privacy choices in the website footer or account menu. Turning off analytics also stops recordings. Turning off RB2B can reload the page." },
    { k: "Tracking exclusions", v: "These tools stay off on supplier share pages and when the browser sends Do Not Track." },
  ],
};

export const ACCESS: FactSection = {
  id: "access",
  title: "Sign-in and access",
  short: "Organizations can assign roles, require two-step sign-in and manage API keys.",
  rows: [
    { k: "Sign-in", v: "Open Sign in to see the methods available on this site. These can include a password or a single-use email link. ScaleCAD stores passwords of 8 to 128 characters as Argon2id hashes. Single sign-on through SAML or OIDC is set up with ScaleCAD support for your organization." },
    { k: "Two-step sign-in", v: "An admin can require it for members. Use an authenticator app or one of ten single-use recovery codes. After five wrong codes, entry pauses for at least 15 minutes. Single sign-on uses the identity provider’s checks." },
    { k: "Sessions", v: "A signed session cookie lasts up to 30 days. Use Security to sign out other browsers or every browser." },
    { k: "Roles", v: "Admins manage the organization. Members can check parts and edit records. Viewers can read records." },
    { k: "API keys", v: "Each key belongs to a person and an organization. You can grant read-only or read and write access. Choose 30, 90 or 365 days or no expiry. Admins can revoke keys in their organization." },
    { k: "Activity log", v: "Admins can review and export sign-ins, two-step changes, API key activity, invitations and role changes." },
  ],
};

// services/data_deletion_service.py commits record changes before process()
// removes files. account_deletion_service.py and deleted_account_allowance.py
// preserve shared work, billing references and limits on free use.
export const DELETING: FactSection = {
  id: "delete",
  title: "Keeping and deleting",
  short: "Deleting a part removes its records first. Stored files can take longer to remove. Backups and downloaded copies can remain.",
  link: { label: "Privacy requests", href: "/privacy#retention" },
  rows: [
    { k: "How long", v: "Standard records stay until deleted. Controlled files follow their retention policy. An active hold can pause disposal or account deletion." },
    { k: "Saved parts", v: "Admins can delete eligible parts. Members can delete an eligible part if no one else checked or costed it." },
    { k: "Deleting a part", v: "From Parts, delete the file’s checks, cost records and linked actual costs. Links to those records stop working. Quote packages lose the part. You can keep repaired copies. It can’t be undone." },
    { k: "File cleanup", v: "ScaleCAD removes PDFs and stored files in a separate step. It can retry a failed removal. The deletion receipt shows progress." },
    { k: "What stays", v: "The deletion record includes who deleted the part, when and its file fingerprint. Free checks and catalog limits can still use file fingerprints. Usage counts remain without the file fingerprint." },
    { k: "Deleting the organization", v: "An admin can delete the organization for all members. Their accounts stay. The deleting admin can keep their subscription. Other members’ subscriptions stay unchanged." },
    { k: "Audit history", v: "Organization deletion clears details from past audit events, including the email, network address and browser. A separate event records who deleted the organization." },
    { k: "Your account", v: "Open Security under Account to delete your account and cancel your subscription. If you’re the only admin and there are other members, assign another admin or delete the organization first." },
    { k: "Shared work", v: "Account deletion removes organizations where you were the only member. Other organizations keep the work you did there. Removing a member ends their workspace access." },
    { k: "After account deletion", v: "ScaleCAD keeps a deletion record and a one-way email fingerprint with counts of free checks and catalog parts used. Billing references and invoices can remain." },
    { k: "Backups and copies", v: "Deleting in ScaleCAD does not erase backups, earlier file versions in storage, downloads or copies on other devices." },
    { k: "Taking data out", v: "You can export cost records as JSON, CSV or PDF." },
  ],
};

export type Service = { name: string; gets: string; when: string };
export const SERVICES_NOTE = "These integrations depend on deployment settings, account permissions and privacy choices. Ask the operator for the active providers, destinations and retention terms before sharing restricted data.";

export const SERVICES: Service[] = [
  { name: "Application, storage and database hosts", gets: "Files, results and account data", when: "As configured for this deployment" },
  { name: "Resend (email)", gets: "Email addresses, sign-in links, password resets and invitations. Pilot notifications include the receipt, work email, company, deployment status and description of the request", when: "When email delivery is configured and a message is sent" },
  { name: "Twilio (text messages)", gets: "Phone number and verification code", when: "During phone verification" },
  { name: "Stripe (payments)", gets: "Billing and payment details", when: "When you use paid services" },
  { name: "Cloudflare Turnstile", gets: "Browser verification details", when: "When enabled for account or pilot forms" },
  { name: "Google or your organization’s sign-in provider", gets: "The sign-in request and account identifiers", when: "When you sign in through that provider" },
  { name: "Notion (ScaleCAD’s customer list)", gets: "Account ID, email, contact phone and name if supplied, time zone, sign-in method, registration date and last visit. Saved campaign and location details if available. No CAD files, file names or results", when: "When enabled for your account, independent of analytics" },
  { name: "Replicate (Photo to 3D)", gets: "Processed images from your photos", when: "Only for remote processing with your consent" },
  { name: "Webhook recipients", gets: "Event details configured for delivery", when: "When an organization connects an endpoint and the event occurs" },
  { name: "Trace collector", gets: "Request and organization identifiers, timing and size information", when: "When the operator enables trace export" },
  { name: "Sentry (error reports)", gets: "Error and diagnostic details", when: "When error reporting is enabled and a failure is reported" },
  { name: "PostHog (product analytics)", gets: "Activity, account identifiers and device details, with page text masked", when: "Only with product analytics on" },
  { name: "PostHog (session recordings)", gets: "Recordings of selected public pages with text masked and form inputs blocked", when: "Only with analytics and session recordings on" },
  { name: "RB2B (business visitors)", gets: "Visits to selected public pages for sales follow-up", when: "Only with business visitor identification on" },
];

export const SECTIONS: FactSection[] = [REVIEW, WHERE, WHO, SHARE_LINKS, USE, ACCOUNT, CHOICES, ACCESS, TRANSIT, DELETING];
