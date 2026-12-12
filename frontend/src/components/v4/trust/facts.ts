// Shared by the public review pages and Account → Your files and data.
// Keep operator declarations separate from behavior enforced by ScaleCAD.
export type Fact = { k: string; v: string };
/** `short`: the section in one line, for the page's "In short" summary. */
export type FactSection = { id: string; title: string; short?: string; note?: string; link?: { label: string; href: string }; rows: Fact[] };

/** The line shown where a file is picked or dropped. */
export const UPLOAD_LINE = "Get approval before uploading restricted files. Share links and packages can include original CAD. ScaleCAD doesn’t train models on your files.";

/** The page's title, meta facts and where it lives. */
export const DATA_PAGE = {
  title: "Your files and data",
  meta: ["Stored by organization", "Optional CAD sharing", "No model training on CAD"],
} as const;

export const REVIEW: FactSection = {
  id: "review",
  title: "Before sharing restricted files",
  short: "Use the sample until your organization approves the data, recipients and deployment.",
  rows: [
    { k: "Until approval", v: "Use the sample or synthetic parts. Keep restricted CAD, file links and supplier prices out of forms and email." },
    { k: "Locations and access", v: "Ask who can access each copy and where it goes, including temporary storage, processing, support, logs and backups. Check the provider, region and key owner for each." },
    { k: "Approval", v: "Agree on the files, purpose, sites, recipients, retention and deletion owner in writing. Check the dates and review again if the scope or deployment changes. Keep real files out while any destination is unresolved." },
  ],
};

export const WHERE: FactSection = {
  id: "where",
  title: "Where your files are kept",
  short: "ScaleCAD saves checked files for your organization and makes repairs on copies.",
  rows: [
    { k: "Your file", v: "A completed check saves your original file and a copy in millimetres for costing. Temporary upload chunks and working files can remain until cleanup, even if a check fails." },
    { k: "Previews", v: "Preview and Fit in assembly process your files to produce a view. Opening a preview alone does not create a saved part." },
    { k: "Copies ScaleCAD makes", v: "A fix or a mesh repair saves a copy as a new part, linked to your file. Your file is never changed." },
    { k: "Results", v: "Checks, costs and records are saved in ScaleCAD’s database under your organization." },
  ],
};

export const WHO: FactSection = {
  id: "who",
  title: "Who can see them",
  short: "Access depends on your role and any restrictions on the part. Review links and exported copies separately.",
  rows: [
    { k: "Your organization", v: "Members can see shared workspace records according to their role. Controlled parts can require a separate grant for a specific use and action." },
    { k: "Other organizations", v: "Membership of another organization gives no access to your workspace. A recipient can still see what you share with them." },
    { k: "Downloads", v: "An RFQ package or share link can include the original CAD if you select it. Authorized users can also download files and export records. Each download creates a copy outside ScaleCAD." },
    { k: "ScaleCAD staff", v: "Platform administrators can see account and activity details such as names, emails, file names, check results and network addresses. They can’t open your files from that admin view." },
    { k: "Server operators", v: "People who run ScaleCAD’s servers can reach the storage and the database, as with any hosted service." },
  ],
};

/** Share links as the Share dialog makes them (backend share_links.py, supplier_links.py). */
export const SHARE_LINKS: FactSection = {
  id: "share",
  title: "Share links",
  short: "Anyone with a share link can open it without signing in. It ends after 7 days unless you pick another length, and shows your cost only if you include it.",
  link: { label: "Your share links", href: "/app/account/links" },
  rows: [
    { k: "Who sees it", v: "Anyone with the link, without signing in. A check’s link shows the file name, the verdicts, the findings and the measurements. A part’s link, for a supplier, shows the part, its size, material and specs, the quantity and your note. A package’s link shows the package." },
    { k: "Your cost", v: "A part’s link shows your cost estimate only when you turn it on in the Share dialog. A package’s link includes it only if you added it to the package. Links made before that choice existed show no cost." },
    { k: "Original CAD", v: "A part link includes the CAD file only when you explicitly include it. A package link offers the files already in the package, including a downloadable ZIP. Check the brief and note for sensitive details." },
    { k: "How long", v: "A link ends 7 days after it’s made, unless whoever makes it picks 1, 30 or 90 days or a date up to a year ahead. Links made before end dates existed were given one, 30 days after the change." },
    { k: "Switching off", v: "The person who made a link, or an admin, can switch it off at any time in Share links. This blocks new access through the link. It cannot recall copies already downloaded." },
  ],
};

export const USE: FactSection = {
  id: "use",
  title: "How your files are used",
  short: "ScaleCAD does not train models on your CAD. Similarity searches use parts from your organization.",
  rows: [
    { k: "Purpose", v: "To check, cost and fix your parts, show them to your team and prepare the records or packages you request." },
    { k: "Training", v: "ScaleCAD does not add your CAD to a shared training collection. Eligible job costs can adjust estimates for your organization." },
    { k: "Similar parts", v: "ScaleCAD keeps 18 shape measurements of each part to suggest similar parts from your own organization. They’re never compared with another organization’s parts." },
    { k: "AI services", v: "Design Studio interprets your description with fixed rules on ScaleCAD’s servers." },
  ],
};

export const TRANSIT: FactSection = {
  id: "transit",
  title: "Connections",
  rows: [
    { k: "In transit", v: "When production TLS enforcement is on, ScaleCAD checks database and cache connection settings at startup. Confirm HTTPS and internal connection settings with the operator for this deployment." },
  ],
};

/** This deployment's own configuration, from GET /api/v1/deployment (null when it couldn't be read). */
export type DeploymentFacts = {
  file_storage: { kind: "local" | "s3"; region: string | null; encryption: "sse-kms" | null; s3_compatible: boolean };
  declared: { hosting: string | null; data_region: string | null; encryption_at_rest: string | null; backup_retention_days: number | null };
};

const NOT_STATED = "Not stated for this deployment.";

function declaration(text: string | null | undefined) {
  const value = typeof text === "string" ? text.trim().replace(/[.\s]+$/, "") : "";
  return value ? `${value}.` : NOT_STATED;
}

function fileStorage(store: DeploymentFacts["file_storage"] | undefined) {
  if (store?.kind === "local") return "On the server’s own disk.";
  if (store?.kind !== "s3" || typeof store.s3_compatible !== "boolean") return NOT_STATED;
  const service = store.s3_compatible ? "S3-compatible object store" : "Amazon S3";
  const region = typeof store.region === "string" && store.region.trim() ? store.region.trim() : "not stated";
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
      { k: "File storage", v: fileStorage(d?.file_storage) },
      { k: "Hosting provider", v: declaration(declared?.hosting) },
      { k: "Data region", v: declaration(declared?.data_region) },
      { k: "Encryption at rest", v: declaration(declared?.encryption_at_rest) },
      { k: "Backups", v: days != null && Number.isInteger(days) && days > 0 && days <= 3650
        ? `The operator reports a retention period of ${days} ${days === 1 ? "day" : "days"}. Confirm the locations and disposal process separately.`
        : NOT_STATED },
    ],
  };
}

/** What signing up and signing in collect, and where it goes (it-13). */
export const ACCOUNT: FactSection = {
  id: "account",
  title: "Your account details",
  short: "Where customer sync is enabled, contact details can go to Notion independently of analytics choices.",
  rows: [
    { k: "At sign-up", v: "Your name, email, password (kept only as a one-way hash), optional phone number and your browser’s timezone." },
    { k: "Phone check", v: "When enabled, Twilio sends and checks the code. The verified number stays on your account so one number can’t unlock free checks twice." },
    { k: "Customer list", v: "When sync is enabled for your account, ScaleCAD sends your name, email, phone, timezone, sign-in method, sign-up date and last visit to Notion for support and follow-up. Campaign source and approximate location require product analytics." },
    { k: "Deleting your account", v: "Where customer sync is enabled, ScaleCAD requests removal of contact details and a move to Notion’s trash. Ask about any remaining copies during a privacy review." },
  ],
};

/** The three separate privacy choices (it-23); each off until turned on. */
export const CHOICES: FactSection = {
  id: "choices",
  title: "Privacy choices",
  short: "Product analytics, session recordings and business visitor identification are three separate choices, all off until you turn one on.",
  rows: [
    { k: "Product analytics", v: "PostHog counts pages and button clicks with all text masked, browser and device type, and errors with their messages removed. It may infer approximate country, region and city from your connection." },
    { k: "Session recordings", v: "PostHog records public website pages with all text and form fields masked. Never inside the app. Needs product analytics." },
    { k: "Business visitor identification", v: "RB2B uses cookies and public website visits to tell ScaleCAD’s sales team which company visited. Never inside the app." },
    { k: "Changing them", v: "Privacy choices at the foot of the website or in the account menu shows what is on and changes it in place. Turning one off stops it at once; RB2B stops with a page reload." },
    { k: "Never asked", v: "Supplier share pages load none of these. Browsers that send Do Not Track get none of them." },
  ],
};

/** Signing in and who may do what (it-05, it-18): what the code enforces today. */
export const ACCESS: FactSection = {
  id: "access",
  title: "Sign-in and access",
  short: "Admins can require two-step sign-in. Roles and API keys apply within an organization.",
  rows: [
    { k: "Sign-in", v: "A password (8 to 128 characters, kept as an Argon2id hash) or a single-use email link. Single sign-on (SAML or OIDC) is set up with ScaleCAD support for your organization." },
    { k: "Two-step sign-in", v: "A code from an authenticator app after a password, email-link or Google sign-in, with ten single-use recovery codes. Five wrong codes in a row pause code entry for 15 minutes. An admin can require it for every member. Single sign-on uses the identity provider’s own checks." },
    { k: "Sessions", v: "A signed cookie that lasts 30 days. Changing the password or turning on two-step signs out other browsers, and Security can sign out other browsers or every browser." },
    { k: "Roles", v: "Admin, member or viewer in each organization. Viewers have read access to permitted parts and records. Controlled actions can also require a separate grant." },
    { k: "API keys", v: "Each key belongs to one person and one organization, is read only or read and write, can end after 30, 90 or 365 days, and is kept as a one-way hash. An admin sees every key in the organization and can revoke any of them." },
    { k: "Activity log", v: "Sign-ins, two-step changes, API keys, invitations and role changes, with who and when. Admins read and export 7, 30 or 90 days as CSV." },
  ],
};

/** Deleting a part, the organization (data control, 2026-10-21) or your account (2026-10-22). */
export const DELETING: FactSection = {
  id: "delete",
  title: "Keeping and deleting",
  short: "Holds and retention rules can delay deletion. Backups, provider versions and exported copies need separate review.",
  link: { label: "Privacy requests", href: "/privacy#retention" },
  rows: [
    { k: "How long", v: "Standard records stay until deleted. Controlled files follow their retention policy. An active hold can pause disposal or account deletion." },
    { k: "Deleting a part", v: "For an eligible part, deletion removes the stored file, related checks, cost records, PDFs, actual costs and repaired copies unless you keep the copies. Share links to it stop working. Members may delete parts only they checked or costed. Admins may delete other eligible parts. File cleanup can finish later. It can’t be undone." },
    { k: "Deleting the organization", v: "An admin can delete the organization in Account once holds and controlled records are resolved. All members lose access to that workspace. Review plan cancellation and billing separately." },
    { k: "What stays", v: "A deletion record identifies the file by fingerprint, without its name or results. After organization deletion, audit events remain without email, network address or browser. ScaleCAD retains usage counts, without the files’ fingerprints, and free-check counts." },
    { k: "Backups", v: "Deleting a part affects the active workspace. Backups and the storage provider’s earlier versions of files aren’t changed by it. Ask the operator how long those copies remain." },
    { k: "Your account", v: "You can delete your sign-in account in Account, Security. Organizations only you are in are deleted with it. You leave the others, and what you made there stays with them. Transfer any required ownership first. You cannot proceed while you’re the only admin of an organization others are in. It can’t be undone." },
    { k: "After an account is deleted", v: "ScaleCAD keeps the payment processor’s customer reference and invoices, a deletion record and a one-way fingerprint of the email with the number of free checks and catalog parts used. The email can’t be read back from the fingerprint. Audit events lose the person’s email, network address and browser." },
    { k: "People leaving", v: "Removing someone ends their membership. The organization keeps its parts. Review any active share links and files already downloaded separately." },
    { k: "Taking data out", v: "Cost records export as JSON, CSV or PDF." },
  ],
};

export type Service = { name: string; gets: string; when: string };

export const SERVICES_NOTE = "These integrations depend on deployment settings, account permissions and privacy choices. Ask the operator for the active providers, destinations and retention terms before sharing restricted data.";
export const SERVICES: Service[] = [
  { name: "Application, storage and database hosts", gets: "Files, results and account data", when: "As configured for this deployment" },
  { name: "Resend (email)", gets: "Your email address, for sign-in links, password resets and invites", when: "When an email is sent" },
  { name: "Twilio (text messages)", gets: "Your phone number", when: "When a code is sent to it" },
  { name: "Stripe (payments)", gets: "Billing details. Stripe handles card entry", when: "If you buy Pro" },
  { name: "Cloudflare Turnstile", gets: "A browser check", when: "At sign-up and sign-in when enabled" },
  { name: "Notion (ScaleCAD’s customer list)", gets: "Name, email, phone, timezone, sign-in method, sign-up date and last visit. Campaign source and approximate location only with product analytics on. No files, file names or results", when: "When enabled for your account, whatever your privacy choices. On deletion, ScaleCAD requests removal of contact details and a move to Notion’s trash" },
  { name: "Identity provider", gets: "Sign-in requests and account identifiers", when: "When you use a connected sign-in provider" },
  { name: "Webhook recipients", gets: "Event details configured for delivery", when: "When an organization connects an endpoint and the event occurs" },
  { name: "Trace collector", gets: "Request and organization identifiers, timing and size information", when: "When the operator enables trace export" },
  { name: "Sentry (error reports)", gets: "Error details", when: "When error reporting is enabled and a failure occurs" },
  { name: "PostHog (product analytics)", gets: "Page and button activity with all text masked", when: "Only with product analytics on" },
  { name: "PostHog (session recordings)", gets: "Recordings of public website pages with text and form fields masked. Off inside the app", when: "Only with session recordings on" },
  { name: "RB2B (business visitors)", gets: "Visits to the public website, to identify business visitors for sales follow-up", when: "Only with business visitor identification on, on public pages" },
];

export const SECTIONS: FactSection[] = [REVIEW, WHERE, WHO, SHARE_LINKS, USE, ACCOUNT, CHOICES, ACCESS, TRANSIT, DELETING];
