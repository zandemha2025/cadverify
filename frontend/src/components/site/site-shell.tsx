"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, Menu, UserRound, X } from "lucide-react";
import { SITE_TAGLINE, SITE_NAV, accountEntry, SIGNUP_HREF } from "@/lib/site/navigation";
import { UI_V4 } from "@/lib/ui-v4-flag";
import { R } from "@/components/v4/routes";
import { accountLogout, type LogoutNotice } from "@/lib/account-logout";
import { ANALYTICS_PREFERENCES_EVENT, bindAccountAnalytics, resetAccountAnalytics, track } from "@/lib/analytics";
import { clearSignupPhone } from "@/components/v4/moments/signup-phone";
export { SITE_TAGLINE, SITE_NAV, PILOT_HREF } from "@/lib/site/navigation";

export type SiteSession = { user: { id: number; email: string } | null; usage: { cap: number; remaining: number } | null; siteKey: string; passwordSignup: boolean; nonce?: string; ssoLoginPath: string; freeChecks: { work: number; personal: number } };
const SiteSessionContext = createContext<SiteSession>({ user: null, usage: null, siteKey: "", passwordSignup: false, ssoLoginPath: "", freeChecks: { work: 15, personal: 3 } });
export function SiteSessionProvider({ value, children }: { value: SiteSession; children: React.ReactNode }) {
  useEffect(() => bindAccountAnalytics(value.user?.id, "site"), [value.user?.id]);
  return <SiteSessionContext.Provider value={value}>{children}</SiteSessionContext.Provider>;
}
export const useSiteSession = () => useContext(SiteSessionContext);

export function SiteMark() {
  return <svg width="28" height="28" viewBox="0 0 28 28" fill="none" aria-hidden="true"><rect x="10" y="2" width="8" height="5" rx="1" fill="currentColor" /><rect x="7" y="8" width="14" height="5" rx="1" fill="currentColor" /><rect x="2" y="14" width="24" height="5" rx="1" fill="#FF5B1F" /><rect x="9" y="20" width="10" height="6" rx="1" fill="currentColor" /></svg>;
}

export function SiteCta({ className = "cv-button", children }: { className?: string; children?: React.ReactNode }) {
  const { user, passwordSignup, siteKey } = useSiteSession();
  const { href, label } = accountEntry(!!user, passwordSignup, !!siteKey, UI_V4);
  return (
    <Link className={className} href={href} onClick={() => {
      if (href === SIGNUP_HREF) track("site_create_account_clicked");
    }}>
      {href === SIGNUP_HREF && children ? children : <>{label} <ArrowRight size={16} aria-hidden="true" /></>}
    </Link>
  );
}

export type SiteNavProps = { variant?: "cinematic" | "document"; activeHref?: string };
export function SiteNav({ activeHref }: SiteNavProps) {
  const pathname = usePathname();
  const { user, usage, siteKey, passwordSignup } = useSiteSession();
  const canJoin = passwordSignup || !!siteKey;
  const [open, setOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [notice, setNotice] = useState<LogoutNotice | null>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const links = useRef<HTMLElement>(null);
  const focusAfterResize = useRef<string | null>(null);
  const active = activeHref ?? pathname;

  useEffect(() => {
    if (!open) {
      const href = focusAfterResize.current;
      focusAfterResize.current = null;
      if (href && document.activeElement === document.body) {
        const anchors = links.current?.querySelectorAll("a") ?? [];
        Array.from(anchors).find(link => link.href === href)?.focus();
      }
      return;
    }
    const compact = window.matchMedia("(max-width: 1000px)");
    function dismissOutside({ target }: Event) {
      if (target instanceof Node && !links.current?.contains(target) && !toggle.current?.contains(target)) {
        setOpen(false);
      }
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      toggle.current?.focus();
    }
    function dismissOnResize() {
      focusAfterResize.current = links.current?.querySelector<HTMLAnchorElement>("a:focus")?.href ?? null;
      setOpen(false);
    }
    document.addEventListener("focusin", dismissOutside);
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("keydown", escape);
    compact.addEventListener("change", dismissOnResize);
    return () => {
      document.removeEventListener("focusin", dismissOutside);
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("keydown", escape);
      compact.removeEventListener("change", dismissOnResize);
    };
  }, [open]);

  async function logout() {
    if (loggingOut) return;
    setLoggingOut(true);
    clearSignupPhone();
    resetAccountAnalytics();
    const outcome = await accountLogout(user?.id);
    if (outcome) setNotice(outcome);
    else window.location.replace("/");
  }
  // Keep one list in native tab order, immediately after the toggle when expanded.
  const navigation = (
    <nav ref={links} id="site-navigation" className="cv-site-links" data-open={open} aria-label="Primary" onClick={() => setOpen(false)}>
      {SITE_NAV.map(item => <Link key={item.href} href={item.href} aria-current={active === item.href || active?.startsWith(item.href + "/") ? "page" : undefined}>{item.label}</Link>)}
    </nav>
  );
  return <header className="cv-site-nav" data-signed-in={!!user}>
    <a className="cv-skip" href="#main">Skip to content</a>
    <Link href="/" className="cv-brand" aria-label="ScaleCAD home"><SiteMark />ScaleCAD</Link>
    {!open && navigation}
    <div className="cv-nav-actions">
      {user ? <>
        {usage && <span className="cv-checks">{usage.remaining} of {usage.cap} checks left</span>}
        <SiteCta className="cv-button cv-button-small cv-button-ink" />
        <details className="cv-account">
          <summary aria-label="Account"><UserRound size={18} aria-hidden="true" /></summary>
          <div>{notice ? <>
            <p role={notice.localOnly ? "status" : "alert"}>{notice.message}</p>
            <button type="button" onClick={() => window.location.replace(notice.localOnly ? "/login" : "/")}>
              {notice.localOnly ? "Go to sign in" : "Check account status"}
            </button>
          </> : <>
            <span>{user.email}</span><Link href={UI_V4 ? R.org : "/settings"}>Account settings</Link>
            <button type="button" disabled={loggingOut} onClick={logout}>{loggingOut ? "Logging out…" : "Log out"}</button>
          </>}</div>
        </details>
      </> : <>{canJoin && <Link href="/login" className="cv-login-link">Sign in</Link>}<SiteCta className="cv-button cv-button-small cv-button-ink">Get started <ArrowRight size={16} aria-hidden="true" /></SiteCta></>}
      <button ref={toggle} className="cv-menu-toggle" type="button" aria-label={open ? "Close navigation" : "Open navigation"} aria-expanded={open} aria-controls="site-navigation" onClick={() => setOpen(!open)}>{open ? <X /> : <Menu />}</button>
    </div>
    {open && navigation}
  </header>;
}

export function SiteFooter() {
  const { user } = useSiteSession();
  return <footer className="cv-site-footer"><div className="cv-footer-grid">
    <div><Link href="/" className="cv-brand"><SiteMark />ScaleCAD</Link><p>{SITE_TAGLINE}</p><SiteCta /><a className="cv-text-link" href="mailto:nazeem@scalecad.ai">Talk to our team <ArrowUpRight size={15} aria-hidden="true" /></a></div>
    <nav aria-label="Explore"><h2>Explore</h2><Link href="/teams">Your workflow</Link><Link href="/method">How it works</Link><Link href="/platform">The platform</Link></nav>
    <nav aria-label="Teams"><h2>Teams</h2><Link href="/teams/in-house-manufacturing">In-house manufacturing</Link><Link href="/teams/design-engineering">Design engineering</Link><Link href="/teams/cost-engineering">Cost engineering</Link><Link href="/teams/sourcing">Sourcing</Link><Link href="/teams/shop-owners">Shop owners</Link></nav><nav aria-label="Resources"><h2>Resources</h2><Link href="/security">Security</Link><Link href="/pilot-report">Pilot report</Link></nav>
    <nav aria-label="Company"><h2>ScaleCAD</h2><Link href="/company">Company</Link><Link href="/contact">Contact</Link><Link href="/pilot">Plan a pilot</Link><Link href="/status">Service status</Link>{!user && <Link href="/login">Sign in</Link>}</nav>
  </div><div className="cv-footer-bottom"><span>© {new Date().getFullYear()} ScaleCAD</span><nav aria-label="Legal"><Link href="/privacy">Privacy</Link><Link href="/terms">Terms</Link><Link href="/dpa">Data processing</Link><button type="button" className="cv-footer-pref" onClick={() => window.dispatchEvent(new Event(ANALYTICS_PREFERENCES_EVENT))}>Privacy choices</button></nav></div><div className="cv-footer-wordmark" aria-hidden="true">ScaleCAD</div></footer>;
}

export function SiteFooterTagline({ className }: { className?: string }) {
  return <p className={className}>ScaleCAD — {SITE_TAGLINE}</p>;
}

export function SiteShell({ children }: { children: React.ReactNode }) {
  return <><SiteNav /><main id="main">{children}</main><SiteFooter /></>;
}
