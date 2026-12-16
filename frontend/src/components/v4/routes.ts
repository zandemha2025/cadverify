/**
 * Every v4 route in one place, so screens, the search palette, keyboard
 * shortcuts and the control-inventory check agree on where things live.
 */
export const R = {
  home: "/app",
  setup: "/app/setup",
  check: "/app/check",
  phone: "/app/phone",
  notices: "/app/notices",
  part: (key: string, record?: string | null, view?: { lens: string } | { problem: string; method: string }) => {
    const params = new URLSearchParams();
    if (record) params.set("record", record);
    if (view && "lens" in view) params.set("lens", view.lens);
    if (view && "problem" in view) {
      params.set("problem", view.problem);
      params.set("method", view.method);
    }
    const query = params.toString();
    return `/app/part/${encodeURIComponent(key)}${query ? "?" + query : ""}`;
  },
  partHistory: (key: string) => `/app/part/${encodeURIComponent(key)}/history`,
  /** The part's cost breakdown (it used to be /app/make/workbench?part=…, which redirects here). */
  cost: (key: string) => `/app/part/${encodeURIComponent(key)}/cost`,
  parts: "/app/parts",
  records: "/app/parts/records",
  queue: "/app/decisions",
  transition: "/app/decisions/transition",
  plan: "/app/decisions/planning",
  sourcing: "/app/decisions/sourcing",
  ledger: "/app/decisions/evidence",
  quality: "/app/decisions/quality",
  decisionImports: "/app/decisions/imports",
  controls: "/app/decisions/controls",
  uses: (key: string) => `/app/decisions?part=${encodeURIComponent(key)}`,
  record: (id: string) => `/app/parts/records/${encodeURIComponent(id)}`,
  analyses: "/app/parts/analyses",
  analysis: (id: string) => `/app/parts/analyses/${encodeURIComponent(id)}`,
  compare: "/app/parts/compare",
  packages: "/app/parts/packages",
  pkg: (id: string) => `/app/parts/packages/${encodeURIComponent(id)}`,
  programs: "/app/parts/programs",
  many: "/app/many",
  batch: (id: string) => `/app/many/${encodeURIComponent(id)}`,
  triage: "/app/many/triage",
  imports: "/app/many/imports",
  bom: "/app/many/bom",
  studio: "/app/make",
  fit: "/app/make/fit",
  photo: "/app/make/photo",
  shop: "/app/shop",
  rates: "/app/shop/rates",
  actuals: "/app/shop/actuals",
  changes: "/app/shop/changes",
  org: "/app/account",
  sso: "/app/account/sso",
  security: "/app/account/security",
  api: "/app/account/api",
  billing: "/app/account/billing",
  notifications: "/app/account/notifications",
  activity: "/app/account/activity",
  data: "/app/account/data",
  links: "/app/account/links",
} as const;

export const SUPPLIER_REPLIES = `${R.actuals}?view=replies`;

export type NavSection = "home" | "parts" | "decisions" | "many" | "make" | "shop" | "account";

/**
 * Top-bar sections, in the order of the ops owner's job: your parts, which of
 * them to make on your own machines (make or buy across parts, with batches and
 * imports beside it), your shop, then the design tools. `pilot` marks a
 * pilot-plan section (shown, labelled, gated on use); none is labelled today.
 */
export const NAV: { key: NavSection; label: string; href: string; pilot?: boolean }[] = [
  { key: "home", label: "Home", href: R.home },
  { key: "parts", label: "Parts", href: R.parts },
  { key: "decisions", label: "Decisions", href: R.queue },
  { key: "many", label: "Machine fit", href: R.triage },
  { key: "shop", label: "Your shop", href: R.shop },
  { key: "make", label: "Design tools", href: R.studio },
];

/** Sibling tabs per section (the `.subnav` row under a page title). */
export const TABS: Record<Exclude<NavSection, "home">, { label: string; href: string }[]> = {
  decisions: [
    { label: "Work queue", href: R.queue },
    { label: "Demand", href: R.transition },
    { label: "Planning", href: R.plan },
    { label: "Supplier requests", href: R.sourcing },
    { label: "Price evidence", href: R.ledger },
    { label: "Quality", href: R.quality },
    { label: "Imports", href: R.decisionImports },
    { label: "Controls", href: R.controls },
  ],
  parts: [
    { label: "Parts", href: R.parts },
    { label: "Cost records", href: R.records },
    { label: "DFM checks", href: R.analyses },
    { label: "Compare", href: R.compare },
    { label: "RFQ packages", href: R.packages },
    { label: "Programs", href: R.programs },
  ],
  many: [
    { label: "Batches", href: R.many },
    { label: "Machine fit", href: R.triage },
    { label: "Imports", href: R.imports },
  ],
  make: [
    { label: "Design Studio", href: R.studio },
    { label: "Fit in assembly", href: R.fit },
    { label: "Photo to 3D", href: R.photo },
  ],
  shop: [
    { label: "Machines and printers", href: R.shop },
    { label: "Rates", href: R.rates },
    { label: "Actual costs", href: R.actuals },
    { label: "Changes to review", href: R.changes },
  ],
  account: [
    { label: "Organization", href: R.org },
    { label: "Single sign-on", href: R.sso },
    { label: "Security", href: R.security },
    { label: "API and keys", href: R.api },
    { label: "Plan and billing", href: R.billing },
    { label: "Notifications", href: R.notifications },
    { label: "Activity", href: R.activity },
    { label: "Share links", href: R.links },
    { label: "Files and data", href: R.data },
  ],
};

/** Which top-bar section a pathname belongs to. A part's cost breakdown belongs with the part, under Parts. */
export function sectionOf(pathname: string): NavSection {
  if (pathname === R.queue || pathname.startsWith(R.queue + "/")) return "decisions";
  if (pathname.startsWith("/app/parts") || pathname.startsWith("/app/part/") || pathname.startsWith("/app/check")) return "parts";
  if (pathname.startsWith("/app/many")) return "many";
  if (pathname.startsWith("/app/make")) return "make";
  if (pathname.startsWith("/app/shop")) return "shop";
  if (pathname.startsWith("/app/account")) return "account";
  return "home";
}

/** Single-letter go-to keys (X8). They fire outside text fields and dialogs, never with a modifier held. */
export const GO_KEYS: Record<string, string> = {
  h: R.home,
  p: R.parts,
  r: R.records,
  g: R.programs,
  m: R.shop,
  t: R.triage,
  c: R.rates,
  f: R.fit,
};
