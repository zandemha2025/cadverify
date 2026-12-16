"use client";

/**
 * v4 shell: the one-line top bar (sections, search, Check a part, notifications,
 * account), the search-and-commands palette (⌘K) and keyboard shortcuts (?).
 * Pages render inside `.ob`, the scope every v4 style lives under.
 */
import * as React from "react";
import { CAD_UPLOAD_ACCEPT } from "@/lib/cad-file";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { accountHeaders, WORKSPACE_CHANGED, browserWorkspace, workspaceFetch } from "@/lib/workspace-binding";
import { useAuth } from "@/components/ui/auth-provider";
import { API_BASE } from "@/lib/api-base";
import { browserPendingPartStore, peekPendingPartFor } from "@/lib/pending-part";
import { ANALYTICS_PREFERENCES_EVENT } from "@/lib/analytics";
import { CHOICES_EVENT, choicesSummary, readChoices, trackingFreePath, type PrivacyChoices } from "@/lib/privacy-choices";
import { inEnabledDocument } from "@/lib/processors";
import { NAV, R, GO_KEYS, sectionOf } from "./routes";
import { setPendingFile } from "./pending-file";
import { Palette, PaletteProvider, searchWords, usePalette } from "./palette";
import { cx } from "./ui";
import { WorkBar } from "./work/work-bar";
import { useFocusTrap } from "./moments/focus";
import { checkBlockedLine, isCustomerAdmin, isCustomerWriter } from "./viewer-access";
import { accessNotice, accessReader, checkoutNotice, initialAccess, type Usage, type Orgs, type UploadAccess } from "./upload-access";
import { retireLegacyPreviews } from "./part/mesh-cache";
import { switchBlockReason } from "./part/store-activity";
import { primeLengthUnit } from "./units/use-units";
import { navOverflow } from "./nav-overflow";
import { readSingleKeyShortcuts, writeSingleKeyShortcuts } from "./single-key-shortcuts";

/** The Pilot tag on a nav section; Many parts says what a work-email account gets free instead. */
function navTag(key: string, usage: Usage | null): string {
  const c = (usage as { catalog?: { eligible?: boolean; unlimited?: boolean; remaining?: number | null } } | null)?.catalog;
  if (key !== "many" || !c) return "Pilot";
  if (c.unlimited || usage?.plan === "pilot") return "Pilot";
  if (c.eligible && typeof c.remaining === "number" && c.remaining > 0) return `${c.remaining} free`;
  return "Pilot";
}

const ShellContext = React.createContext<{
  organization: Orgs["list"][number] | null;
  pickFile: () => void;
  openShortcuts: () => void;
  usage: Usage | null;
  uploadAccess: UploadAccess;
  refreshUsage: () => void;
  reportUnavailablePhone: () => void;
  /** Set for an org viewer: the line saying why Check a part is off. */
  checkBlocked: string | null;
}>({ organization: null, pickFile: () => {}, openShortcuts: () => {}, usage: null, uploadAccess: "pending", refreshUsage: () => {}, reportUnavailablePhone: () => {}, checkBlocked: null });

export function useShell() {
  return React.useContext(ShellContext);
}

export function UploadAccessNotice() {
  const { uploadAccess, refreshUsage } = useShell();
  const message = accessNotice[uploadAccess];
  if (!message) return null;
  return (
    <>
      <span role={uploadAccess === "pending" ? "status" : "alert"}>{message}</span>
      {uploadAccess === "failed" && <button className="btn ink sm" type="button" onClick={refreshUsage}>Retry access</button>}
      {uploadAccess === "changed" && <button className="btn ink sm" type="button" onClick={() => window.location.replace(R.home)}>Open Home</button>}
    </>
  );
}

type HoldReason = "phone-unavailable" | "controlled" | "paused";


// Only recovery, containment and account safety stay available during an incident.
// Controlled workspaces can also read their governed decisions.
function holdForPage(access: UploadAccess, path: string): HoldReason | null {
  if (access === "phone-unavailable") {
    return path === R.home || path === R.check || path === R.phone ? access : null;
  }
  if (access !== "paused" && access !== "controlled") return null;
  if (path === R.controls || path === R.security || path === R.data || path === R.sourcing) return null;
  if (access === "controlled" && path === R.queue) return null;
  return access;
}

export function UploadHold({ reason, showControls = false, showSent = false }: {
  reason: HoldReason;
  showControls?: boolean;
  showSent?: boolean;
}) {
  return (
    <main className="world page" style={{ display: "grid", placeItems: "center", padding: 24 }}>
      <section style={{ maxWidth: 460, minWidth: 0, overflowWrap: "anywhere" }}>
        <h1 className="lead">
          {reason === "phone-unavailable" ? "Phone codes unavailable" : reason === "paused" ? "Uploads paused" : "Controlled uploads only"}
        </h1>
        <p className="sub" role="status">{accessNotice[reason]}</p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 20 }}>
          {showControls && <Link className="btn ink" href={R.controls}>Organization controls</Link>}
          {reason === "controlled" && <Link className="btn" href={R.queue}>Decisions</Link>}
          {showSent && <Link className="btn" href={R.sourcing + "?tab=sent"}>Sent requests</Link>}
          {reason === "phone-unavailable" && <>
            <Link className="btn ink" href="/contact#general">Contact support</Link>
            <Link className="btn" href={R.parts}>Saved parts</Link>
          </>}
          <button type="button" className="btn" onClick={() => window.location.reload()}>Check access again</button>
        </div>
      </section>
    </main>
  );
}

function initials(email: string): string {
  const name = email.split("@")[0] ?? "";
  const parts = name.split(/[._-]+/).filter(Boolean);
  const two = parts.length >= 2 ? parts[0][0] + parts[1][0] : name.slice(0, 2);
  return two.toUpperCase() || "?";
}

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

export function V4Shell({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  return (
    <PaletteProvider>
      <ShellInner key={user?.id}>{children}</ShellInner>
    </PaletteProvider>
  );
}

function ShellInner({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname() ?? "";
  const palette = usePalette();
  const fileRef = React.useRef<HTMLInputElement>(null);
  const [shortcuts, setShortcuts] = React.useState(false);
  const [singleKeys, setSingleKeys] = React.useState(false);
  const [{ usage, orgs, uploadAccess }, setAccess] = React.useState(initialAccess);
  const { user: me, signOut } = useAuth();
  const accountId = me?.id;
  const reader = React.useMemo(() => accessReader((next) => {
    if (next.uploadAccess === "changed") browserWorkspace.stop();
    const changed = next.orgs && (!accountId || !browserWorkspace.bind(accountId, next.orgs.active));
    setAccess(prior => prior.uploadAccess === "changed" || changed ? { ...initialAccess, uploadAccess: "changed" } : next);
  }, async (path, init) => {
    if (!accountId) return new Response(null, { status: 401 });
    return workspaceFetch(path, { ...init, headers: accountHeaders(accountId) });
  }), [accountId]);
  const { refresh: refreshUsage, reportUnavailablePhone } = reader;

  React.useEffect(() => setSingleKeys(readSingleKeyShortcuts()), []);
  const changeSingleKeys = (enabled: boolean) => {
    setSingleKeys(enabled);
    writeSingleKeyShortcuts(enabled);
  };

  React.useEffect(() => { void retireLegacyPreviews(); }, []);
  const workspaceId = orgs?.active;
  React.useEffect(() => {
    if (workspaceId) primeLengthUnit();
  }, [workspaceId]);
  React.useEffect(() => {
    const changed = () => {
      reader.cancel();
      setAccess({ ...initialAccess, uploadAccess: "changed" });
    };
    const visibility = () => {
      if (document.visibilityState === "hidden") reader.suspend();
      else void reader.resume();
    };
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) visibility();
    };
    window.addEventListener(WORKSPACE_CHANGED, changed);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", reader.suspend);
    window.addEventListener("pageshow", restored);
    visibility();
    window.addEventListener("proofshape:usage-changed", refreshUsage);
    return () => {
      reader.cancel();
      window.removeEventListener(WORKSPACE_CHANGED, changed);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", reader.suspend);
      window.removeEventListener("pageshow", restored);
      window.removeEventListener("proofshape:usage-changed", refreshUsage);
    };
  }, [reader, refreshUsage]);

  // On a phone the tabs scroll sideways: fade the edge that has more, and bring the open tab into view.
  const navRef = React.useRef<HTMLElement>(null);
  const [navMore, setNavMore] = React.useState<{ left: boolean; right: boolean }>({ left: false, right: false });
  const measureNav = React.useCallback(() => {
    const n = navRef.current;
    if (!n) return;
    const next = navOverflow(n.scrollLeft, n.clientWidth, n.scrollWidth);
    setNavMore((cur) => (cur.left === next.left && cur.right === next.right ? cur : next));
  }, []);
  React.useEffect(() => {
    const n = navRef.current;
    const on = n?.querySelector<HTMLElement>(".pl.on");
    if (n && on && n.scrollWidth > n.clientWidth) n.scrollLeft = Math.max(0, on.offsetLeft - (n.clientWidth - on.offsetWidth) / 2);
    measureNav();
    window.addEventListener("resize", measureNav);
    return () => window.removeEventListener("resize", measureNav);
  }, [pathname, measureNav]);
  // An org viewer reads the org's parts but can't check new ones: Check a part
  // is off, and anything that would open the file picker lands on the check
  // page, which says why.
  const organization = orgs?.list.find((o) => o.org_id === orgs.active) ?? null;
  const checkBlocked = checkBlockedLine(organization, orgs?.accountCanWrite);
  const blocked = accessNotice[uploadAccess] ?? checkBlocked;

  const pickFile = React.useCallback(() => {
    if (uploadAccess === "ready") fileRef.current?.click();
    else if (uploadAccess === "phone") router.push(R.phone + "?next=" + encodeURIComponent(R.check));
    else router.push(R.check);
  }, [router, uploadAccess]);

  // A return URL can prompt a refresh. Only the account can confirm the plan.
  const [returned, setReturned] = React.useState(false);
  const [waiting, setWaiting] = React.useState(false);
  React.useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("upgraded") !== "1") return;
    setReturned(true);
    url.searchParams.delete("upgraded");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, []);
  React.useEffect(() => {
    if (!returned || usage?.plan === "pro") return;
    const timer = window.setTimeout(refreshUsage, 4000);
    return () => window.clearTimeout(timer);
  }, [returned, usage?.plan, refreshUsage]);
  const canResume = returned && usage?.plan === "pro" && (uploadAccess === "ready" || uploadAccess === "phone");
  React.useEffect(() => {
    if (!canResume) return;
    let live = true;
    void peekPendingPartFor(browserPendingPartStore(), browserWorkspace.identity()).then(part => {
      if (live) setWaiting(Boolean(part));
    });
    return () => { live = false; };
  }, [canResume, workspaceId]);

  const section = sectionOf(pathname);
  const limited = uploadAccess === "controlled" || uploadAccess === "paused";
  const holdEntry = holdForPage(uploadAccess, pathname);
  const showSent = limited && isCustomerWriter(me?.role, organization?.org_role, checkBlocked);
  const phonePageBlocked = pathname === R.phone && uploadAccess !== "phone" && uploadAccess !== "ready";
  const showControls = limited && isCustomerAdmin(me?.role, organization?.org_role, checkBlocked);
  const canSearch = Boolean(workspaceId) && !limited && !phonePageBlocked && !holdEntry;

  // ⌘K / Ctrl K opens search from anywhere; ? and go-to letters only outside text fields and dialogs.
  React.useEffect(() => {
    if (!canSearch) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        palette.setOpen(!palette.open);
        return;
      }
      if (!singleKeys || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (palette.open || shortcuts || document.querySelector(".ob [aria-modal='true']")) return;
      if (e.key === "?") {
        e.preventDefault();
        setShortcuts(true);
        return;
      }
      const href = e.key.toLowerCase() === "v" ? palette.currentPart?.href : GO_KEYS[e.key.toLowerCase()];
      if (href && e.key.length === 1) {
        e.preventDefault();
        router.push(href);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [palette, shortcuts, singleKeys, router, canSearch]);

  if (uploadAccess === "unassigned") return (
    <main className="ob" data-ui="v4" style={{ display: "grid", placeItems: "center", padding: 24 }}>
      <section style={{ maxWidth: 440, minWidth: 0, overflowWrap: "anywhere" }}>
        <h1 className="lead">No workspace connected</h1>
        <p className="sub" role="status">
          Open the invitation email for this account and choose <b>Accept invite</b>. If you need a new link, ask your team’s admin to send one.
        </p>
        <p className="sub">For help with access or billing, <Link href="/contact#general">contact support</Link>.</p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 20 }}>
          <button className="btn ink" type="button" style={{ minHeight: 44, height: "auto", whiteSpace: "normal" }} onClick={() => window.location.replace(R.home)}>
            Check access again
          </button>
          <button className="btn" type="button" style={{ minHeight: 44, height: "auto", whiteSpace: "normal" }} onClick={() => void signOut()}>
            Sign out on all devices
          </button>
        </div>
      </section>
    </main>
  );

  if (uploadAccess === "changed") return (
    <main className="ob" data-ui="v4" style={{ display: "grid", placeItems: "center", padding: 24 }}>
      <section style={{ maxWidth: 420 }}>
        <h1>Your workspace changed</h1>
        <p role="alert">Check the account and organization on Home before choosing a file again.</p>
        <button type="button" className="btn ink" onClick={() => window.location.replace(R.home)}>Open Home</button>
      </section>
    </main>
  );

  return (
    <ShellContext.Provider value={{ organization, pickFile, openShortcuts: () => setShortcuts(true), usage, refreshUsage, reportUnavailablePhone, checkBlocked, uploadAccess }}>
      <div className="ob" data-ui="v4">
        <header className="bar">
          <Link className="brand" href={R.home}>
            <svg width="20" height="20" viewBox="0 0 26 26" fill="none" aria-hidden="true">
              <path d="M13 2.6 22.4 8v10L13 23.4 3.6 18V8L13 2.6Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
              <path d="M3.6 8 13 13.4 22.4 8M13 13.4v10" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
            </svg>
            ScaleCAD
          </Link>
          <nav ref={navRef} aria-label="Main" className={cx(navMore.left && "more-l", navMore.right && "more-r")} style={{ display: "flex", flexWrap: "wrap" }} onScroll={measureNav}>
            {NAV.filter(n => !limited || n.href === R.home || (uploadAccess === "controlled" && n.href === R.queue)).map((n) => (
              <Link key={n.key} className={cx("pl", section === n.key && "on")} href={n.href} aria-current={section === n.key ? "page" : undefined}>
                {n.label}
                {n.pilot ? <small>{navTag(n.key, usage)}</small> : null}
              </Link>
            ))}
          </nav>
          <button className="find" type="button" disabled={!canSearch} onClick={() => palette.setOpen(true)} aria-keyshortcuts="Meta+K Control+K">
            <span className="find-copy">{searchWords(palette.extra).button}</span>
            <span className="kbd" aria-hidden="true">⌘K</span>
          </button>
          <span className="check-action" title={blocked ?? undefined}>
            {uploadAccess === "failed" ? (
              <button className="btn go sm" type="button" aria-label="Retry upload access" aria-describedby="v4-check-blocked" onClick={refreshUsage}>Retry access</button>
            ) : (
              <button className="btn go sm" type="button" onClick={pickFile} disabled={!!blocked} aria-describedby={blocked ? "v4-check-blocked" : undefined}>
                Check a part
              </button>
            )}
            {blocked ? (
              <span id="v4-check-blocked" className="sr">
                {blocked}
              </span>
            ) : null}
          </span>
          {uploadAccess === "ready" && <input
            ref={fileRef}
            type="file"
            accept={CAD_UPLOAD_ACCEPT}
            aria-label="Check a part (top bar file picker)"
            tabIndex={-1}
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              setPendingFile(f, "review");
              router.push(R.check);
            }}
          />}
          {workspaceId && !limited && <Bell />}
          <AccountMenu usage={usage} orgs={orgs} singleKeys={singleKeys} onShortcuts={() => setShortcuts(true)} />
        </header>
        {returned && !limited ? (
          <div className="toast" role="status" style={{ position: "absolute", right: 16, top: 66, zIndex: 20, maxWidth: "calc(100% - 32px)", flexWrap: "wrap" }}>
            <span>{checkoutNotice({ usage, orgs, uploadAccess })}</span>
            {canResume && waiting && (
              <Link href={uploadAccess === "phone" ? R.phone : R.check + "?held=1"} onClick={() => setReturned(false)}>
                Review your part
              </Link>
            )}
            <Link href={R.billing} onClick={() => setReturned(false)}>Manage billing</Link>
            <button type="button" aria-label="Dismiss plan update" onClick={() => setReturned(false)} style={{ border: 0, background: "transparent", color: "inherit", cursor: "pointer", fontSize: 16 }}>
              ✕
            </button>
          </div>
        ) : null}
        {holdEntry ? (
          <UploadHold reason={holdEntry} showControls={showControls} showSent={showSent} />
        ) : workspaceId && !phonePageBlocked ? (
          <>
            {children}
            {!limited && <WorkBar />}
            {canSearch && <Palette onPickFile={pickFile} onShortcuts={() => setShortcuts(true)} singleKeys={singleKeys} checkBlocked={blocked} />}
          </>
        ) : (
          <main style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center", justifyContent: "center", padding: 24 }}>
            {uploadAccess === "viewer" ? (
              <><span role="status">{checkBlocked}</span><Link className="btn" href={R.home}>Open Home</Link></>
            ) : <UploadAccessNotice />}
          </main>
        )}
        {shortcuts && canSearch ? <Shortcuts onClose={() => setShortcuts(false)} singleKeys={singleKeys} onSingleKeysChange={changeSingleKeys} /> : null}
      </div>
    </ShellContext.Provider>
  );
}

function Bell() {
  const pathname = usePathname();
  const [unread, setUnread] = React.useState<number | null>(null);
  React.useEffect(() => {
    let live = true;
    workspaceFetch(`${API_BASE}/notifications?status=open&unread=true&dismissed=false&limit=100`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((p) => {
        if (live) setUnread(p ? (p.notifications?.length ?? 0) : null);
      })
      .catch(() => live && setUnread(null));
    return () => {
      live = false;
    };
  }, [pathname]);
  const label = unread == null ? "Notifications" : `Notifications, ${unread >= 100 ? "100 or more" : unread} unread`;
  return (
    <Link className="btn bell sm" href={R.notifications} aria-label={label}>
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M5 8a5 5 0 0 1 10 0c0 4.2 1.6 5.6 1.6 5.6H3.4S5 12.2 5 8Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
        <path d="M8.3 16.2a1.9 1.9 0 0 0 3.4 0" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
      {unread ? <span className="dot num" aria-hidden="true">{unread >= 100 ? "99+" : unread}</span> : null}
    </Link>
  );
}

function AccountMenu({
  usage,
  orgs,
  singleKeys,
  onShortcuts,
}: {
  usage: Usage | null;
  orgs: Orgs | null;
  singleKeys: boolean;
  onShortcuts: () => void;
}) {
  const { user, signOut } = useAuth();
  const [switchError, setSwitchError] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState(false);
  const [askOut, setAskOut] = React.useState(false);
  const [switching, setSwitching] = React.useState(false);
  const [consent, setConsent] = React.useState<PrivacyChoices | null>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const buttonRef = React.useRef<HTMLButtonElement>(null);

  React.useEffect(() => {
    const read = () => setConsent(readChoices());
    read();
    window.addEventListener(CHOICES_EVENT, read);
    return () => window.removeEventListener(CHOICES_EVENT, read);
  }, []);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setAskOut(false);
        buttonRef.current?.focus();
      }
    };
    const onDown = (e: MouseEvent) => {
      if (!panelRef.current?.contains(e.target as Node) && !buttonRef.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  const active = orgs?.list.find((o) => o.org_id === orgs.active) ?? null;
  const limited = orgs?.mode === "controlled" || orgs?.mode === "paused";
  const email = user?.email ?? "";
  const who = initials(email);
  const role = active?.org_role ? active.org_role[0].toUpperCase() + active.org_role.slice(1) : user?.role ?? "";
  const pro = usage?.plan === "pro";
  const pct = usage && !usage.unlimited && usage.cap ? Math.min(100, Math.round((usage.used / usage.cap) * 100)) : 0;

  const links: [string, string, string][] = [
    ["Organization", R.org, "members, roles"],
    ["Security", R.security, "sign-in, sessions, delete account"],
    ["Your files and data", R.data, "who sees them, deleting"],
    ["API and keys", R.api, ""],
    ["Plan and billing", R.billing, pro ? "Pro" : usage?.unlimited ? "Pilot" : "Free trial"],
    ["Notifications", R.notifications, ""],
  ];

  return (
    <>
      <button
        ref={buttonRef}
        className="btn av sm"
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Account: ${email}${active ? `, ${active.name}` : ""}${role ? `, ${role}` : ""}`}
        onClick={() => { setSwitchError(null); setOpen((o) => !o); }}
        style={open ? { background: "var(--ink)", color: "#fff", borderColor: "var(--ink)" } : undefined}
      >
        {who}
      </button>
      {open ? (
        <div
          ref={panelRef}
          className="swap account-menu"
          role="dialog"
          aria-label="Account"
          style={{
            position: "absolute",
            right: 14,
            top: 60,
            width: "min(324px, calc(100vw - 28px))",
            maxHeight: "calc(100dvh - 74px)",
            overflow: "auto",
            overflowWrap: "anywhere",
            zIndex: 30,
            background: "#fff",
            border: "1px solid rgba(20,24,31,.1)",
            borderRadius: 18,
            boxShadow: "0 18px 50px rgba(20,24,31,.16)",
            padding: 8,
            display: "flex",
            flexDirection: "column",
            gap: 2,
            fontSize: 13.5,
          }}
        >
          <div style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 10px 10px" }}>
            <span style={{ width: 36, height: 36, borderRadius: 999, background: "#141414", color: "#fff", display: "grid", placeItems: "center", fontWeight: 600, fontSize: 13 }} aria-hidden="true">
              {who}
            </span>
            <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
              <b style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis" }}>{email}</b>
              <span style={{ color: "var(--ink3)", fontSize: 12.5 }}>{[role, active?.name].filter(Boolean).join(" · ")}</span>
            </span>
            <button className="btn sm ghost" type="button" aria-label="Close" onClick={() => { setOpen(false); buttonRef.current?.focus(); }} style={{ marginLeft: "auto", flex: "none", minWidth: 44, minHeight: 44, padding: 0 }}>
              ✕
            </button>
          </div>
          {orgs && orgs.list.length > 1 ? (
            <label className="field" style={{ padding: "0 10px 8px" }}>
              Organization
              <select
                aria-label="Active organization"
                value={orgs.active ?? ""}
                disabled={switching}
                onChange={async (e) => {
                  const id = e.target.value;
                  const reason = switchBlockReason();
                  setSwitchError(reason);
                  if (reason) return;
                  setSwitching(true);
                  try {
                    const r = await workspaceFetch(`${API_BASE}/orgs/switch`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ org_id: id }) });
                    if (!r.ok) throw new Error();
                    // Discard the old workspace's routes, searches and in-memory models.
                    window.location.replace(R.home);
                  } catch {
                    setSwitchError("Couldn’t switch organizations. Refresh the page and try again.");
                    setSwitching(false);
                  }
                }}
              >
                {orgs.list.map((o) => (
                  <option key={o.org_id} value={o.org_id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {switchError && <p role="alert" style={{ margin: "0 10px 8px" }}>{switchError}</p>}
          {!limited && usage && !usage.unlimited ? (
            <div style={{ margin: "0 10px 8px", padding: "10px 12px", borderRadius: 12, background: "rgba(20,24,31,.04)", display: "flex", flexDirection: "column", gap: 6 }}>
              <span style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "var(--ink2)" }}>{pro ? "Pro checks this month" : "Free checks"}</span>
                <b className="num" style={{ fontWeight: 600 }}>
                  {usage.used} of {usage.cap} used
                </b>
              </span>
              <span style={{ height: 6, borderRadius: 999, background: "rgba(20,24,31,.1)", overflow: "hidden" }} role="progressbar" aria-label="Checks used" aria-valuemin={0} aria-valuemax={usage.cap} aria-valuenow={usage.used}>
                <span style={{ display: "block", width: `${pct}%`, height: "100%", background: "#141414", borderRadius: 999 }} />
              </span>
              <span style={{ display: "flex", justifyContent: "space-between", color: "var(--ink3)", fontSize: 12.5 }}>
                <span>{pro ? "Resets monthly" : usage.tier === "work" ? "Work email" : "Personal email"}</span>
                <Link href={R.billing} onClick={() => setOpen(false)}>
                  {pro ? "Manage" : "Upgrade"}
                </Link>
              </span>
            </div>
          ) : null}
          <div style={{ height: 1, background: "var(--rule)", margin: "2px 10px 4px" }} />
          {links.filter(([, href]) => !limited || href === R.security || href === R.data).map(([label, href, note]) => (
            <Link key={href} href={href} onClick={() => setOpen(false)} style={{ display: "flex", justifyContent: "space-between", padding: "7px 10px", borderRadius: 10, color: "var(--ink)", textDecoration: "none" }}>
              {label}
              <span style={{ color: "var(--ink3)", fontSize: 12.5 }}>{note}</span>
            </Link>
          ))}
          <div style={{ height: 1, background: "var(--rule)", margin: "4px 10px" }} />
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "6px 10px" }}>
            <span style={{ minWidth: 0 }}>
              Privacy choices{" "}
              <Link href={R.data} onClick={() => setOpen(false)} style={{ fontSize: 12.5 }}>
                Details
              </Link>
              <small style={{ display: "block", color: "var(--ink3)", fontSize: 12 }}>
                {inEnabledDocument() && !trackingFreePath(location.pathname) ? choicesSummary(consent) : "All off on this page"}
              </small>
            </span>
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                setOpen(false);
                window.dispatchEvent(new Event(ANALYTICS_PREFERENCES_EVENT));
              }}
            >
              Change
            </button>
          </div>
          <div style={{ height: 1, background: "var(--rule)", margin: "4px 10px" }} />
          {!limited && <>
            <Link href={`${R.home}?welcome=1`} onClick={() => setOpen(false)} style={{ display: "flex", justifyContent: "space-between", padding: "7px 10px", borderRadius: 10, color: "var(--ink)", textDecoration: "none" }}>
              Start here<span style={{ color: "var(--ink3)", fontSize: 12.5 }}>get started</span>
            </Link>
            <button
              type="button"
              className="btn sm ghost"
              onClick={() => {
                setOpen(false);
                buttonRef.current?.focus();
                onShortcuts();
              }}
              style={{ justifyContent: "space-between", color: "var(--ink)", margin: "0 2px", fontWeight: 400, fontSize: 13.5 }}
            >
              Keyboard shortcuts{singleKeys ? <span style={{ color: "var(--ink3)", fontSize: 12.5 }}>?</span> : null}
            </button>
          </>}
          {askOut ? (
            <div className="swap" role="alertdialog" aria-label="Sign out" style={{ margin: "4px 6px 2px", padding: "10px 12px", borderRadius: 12, background: "var(--bad-bg)", display: "flex", flexDirection: "column", gap: 8 }}>
              <span style={{ color: "var(--ink2)" }}>Sign out{active ? ` of ${active.name}` : ""}? You&apos;re signed out on every device. Saved parts and decisions stay.</span>
              <span style={{ display: "flex", gap: 6 }}>
                <button className="btn sm ink" type="button" onClick={() => void signOut()}>
                  Sign out
                </button>
                <button className="btn sm" type="button" onClick={() => setAskOut(false)}>
                  Cancel
                </button>
              </span>
            </div>
          ) : (
            <button className="btn sm ghost" type="button" onClick={() => setAskOut(true)} style={{ justifyContent: "flex-start", color: "var(--bad)", margin: "0 2px" }}>
              Sign out
            </button>
          )}
        </div>
      ) : null}
    </>
  );
}

const KEYS: [string, string[]][] = [
  ["Search and commands", ["⌘", "K"]],
  ["Same, on Windows and Linux", ["Ctrl", "K"]],
  ["These shortcuts", ["?"]],
  ["Close the sheet, dialog, menu or popover on top", ["Esc"]],
  ["Turn the part", ["←", "→"]],
  ["Home", ["H"]],
  ["The part you have open", ["V"]],
  ["Parts", ["P"]],
  ["Cost records", ["R"]],
  ["Programs", ["G"]],
  ["Machines and printers", ["M"]],
  ["Machine fit, across parts", ["T"]],
  ["Rates and actual costs", ["C"]],
  ["Fit in assembly", ["F"]],
];

function Shortcuts({ onClose, singleKeys, onSingleKeysChange }: { onClose: () => void; singleKeys: boolean; onSingleKeysChange: (enabled: boolean) => void }) {
  const ref = React.useRef<HTMLElement>(null);
  const onKeyDown = useFocusTrap(ref, onClose);
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 40, display: "grid", placeItems: "start center", paddingTop: 96 }}>
      <button type="button" tabIndex={-1} aria-hidden="true" onClick={onClose} style={{ position: "absolute", inset: 0, border: 0, background: "rgba(237,239,242,.55)", backdropFilter: "blur(2px)" }} />
      <section ref={ref} role="dialog" aria-modal="true" aria-labelledby="ks-title" tabIndex={-1} onKeyDown={onKeyDown} style={{ position: "relative", width: 560, maxWidth: "calc(100% - 32px)", maxHeight: "calc(100dvh - 128px)", overflow: "auto", background: "#fff", borderRadius: 20, border: "1px solid var(--rule)", boxShadow: "0 30px 80px rgba(20,24,31,.2)", padding: "18px 20px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
          <div>
            <h1 className="ptitle" id="ks-title">
              Keyboard shortcuts
            </h1>
            <p className="pmeta" style={{ marginTop: 6 }}>
              <span>Letter and ? keys are {singleKeys ? "on" : "off"}</span>
              <span>Esc closes whatever is on top</span>
            </p>
          </div>
          <button data-autofocus className="btn sm" type="button" onClick={onClose} aria-label="Close keyboard shortcuts">
            ✕
          </button>
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 14, minHeight: 44, cursor: "pointer" }}>
          <input type="checkbox" checked={singleKeys} onChange={(e) => onSingleKeysChange(e.target.checked)} aria-describedby="ks-preference" />
          Single-key shortcuts
        </label>
        <p id="ks-preference" className="smeta">Saved in this browser. Search, Escape and arrow keys work either way.</p>
        <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: "8px 16px", marginTop: 14, fontSize: 13.5 }}>
          {KEYS.map(([what, keys]) => (
            <React.Fragment key={what}>
              <span>{what}</span>
              <span style={{ display: "flex", gap: 4 }}>
                {keys.map((k) => (
                  <kbd key={k} style={{ fontFamily: "inherit", fontSize: 12, border: "1px solid var(--rule2)", borderRadius: 6, padding: "1px 7px", background: "#fff" }}>
                    {k}
                  </kbd>
                ))}
              </span>
            </React.Fragment>
          ))}
        </div>
        <p className="smeta" style={{ marginTop: 14 }}>
          When enabled, letter and ? keys work outside text fields and dialogs, without ⌘, Ctrl or Alt.
        </p>
      </section>
    </div>
  );
}
