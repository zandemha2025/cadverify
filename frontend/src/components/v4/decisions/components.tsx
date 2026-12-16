"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeft, ChevronRight, CircleAlert, Download, RefreshCw } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useAuth } from "@/components/ui/auth-provider";
import { R, TABS } from "../routes";
import { isCustomerAdmin, isCustomerWriter } from "../viewer-access";
import { useShell } from "../shell";
import { titleCase, type State } from "./domain";
import { readBlob, requestResource, useRequests, RequestProblem } from "./data";
import "./workspace.css";

export function Workspace({ children }: { children: ReactNode }) {
  const here = usePathname();
  const { organization, checkBlocked, uploadAccess } = useShell();
  const { user } = useAuth();
  const actor = user?.id;
  const limited = uploadAccess === "controlled" || uploadAccess === "paused";
  const tabs = TABS.decisions.filter(({ href }) => {
    if (href === R.controls) return isCustomerAdmin(user?.role, organization?.org_role, checkBlocked);
    if (!limited) return true;
    if (href === R.sourcing) return isCustomerWriter(user?.role, organization?.org_role, checkBlocked);
    return href === R.queue && uploadAccess === "controlled";
  });
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setDelayed(true), 9000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <main className="desk" aria-label="Decisions" key={actor + "/" + organization?.org_id}>
      <header className="desk-bar">
        <span className="desk-org">
          <span className="desk-label">Organization</span> <b dir="auto">{organization?.name ?? "Loading…"}</b>
        </span>
        {tabs.length > 0 && (
          <nav aria-label="Decisions">
            {tabs.map((tab) => (
              <Link key={tab.href} href={tab.href} aria-current={here === tab.href ? "page" : undefined}>
                {tab.label}
              </Link>
            ))}
          </nav>
        )}
      </header>
      {organization ? (
        children
      ) : delayed ? (
        <div className="desk-note" role="alert">
          Couldn’t confirm the active organization.{" "}
          <button className="btn sm" onClick={() => location.reload()}>
            Retry
          </button>
        </div>
      ) : (
        <Waiting />
      )}
    </main>
  );
}

export function Waiting({ label = "Loading records…" }: { label?: string }) {
  return (
    <p role="status" className="desk-wait">
      {label}
    </p>
  );
}

export function Problem({ error, retry }: { error?: RequestProblem | null; retry?: () => void }) {
  if (!error) return null;
  return (
    <div role="alert" className="desk-problem">
      <CircleAlert size={18} aria-hidden />
      <span>
        {error.message}{" "}
        {error.status === 401 ? (
          <a href="/login" target="_blank" rel="noreferrer">
            Sign in in another tab
          </a>
        ) : null}
      </span>
      {retry ? (
        <button type="button" className="btn sm" onClick={retry}>
          <RefreshCw size={14} aria-hidden />
          Retry
        </button>
      ) : null}
    </div>
  );
}

export function ScreenTitle({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="desk-title">
      <div>
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {actions && <div className="desk-actions">{actions}</div>}
    </div>
  );
}

export function Badge({ status }: { status: State | string }) {
  return (
    <span className="desk-badge" data-state={status}>
      {titleCase(status)}
    </span>
  );
}

export function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="desk-empty">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

export function Back({ href = R.queue, label = "Work queue" }: { href?: string; label?: string }) {
  return (
    <Link href={href} className="desk-back">
      <ArrowLeft size={16} aria-hidden />
      {label}
    </Link>
  );
}

export function Field({
  name,
  label,
  children,
  hint,
  wide,
}: {
  name?: string;
  label: string;
  children: ReactNode;
  hint?: string;
  wide?: boolean;
}) {
  return (
    <label className={wide ? "desk-field desk-full" : "desk-field"} htmlFor={name}>
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function Save({ busy, label, disabled = false }: { busy: boolean; label: string; disabled?: boolean }) {
  return (
    <button className="btn ink" type="submit" disabled={busy || disabled} aria-busy={busy}>
      {busy ? "Working…" : label}
      <ChevronRight size={15} aria-hidden />
    </button>
  );
}

export function DownloadFile({
  path,
  label,
  onAccessDenied,
}: {
  path: string;
  label: string;
  onAccessDenied?: () => void;
}) {
  const { resource } = useRequests();
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  async function download() {
    setBusy(true);
    setIssue("");
    try {
      const r = await requestResource(resource(path), 60_000);
      if (!r.ok) {
        if (onAccessDenied && [401, 403, 404].includes(r.status)) {
          onAccessDenied();
          return;
        }
        setIssue(
          r.status === 409
            ? "The file is on hold. Review the latest version."
            : "The file is unavailable. Check your access.",
        );
        return;
      }
      const filename = r.headers.get("content-disposition")?.match(/filename="?([a-zA-Z0-9._-]+)/)?.[1];
      const url = URL.createObjectURL(await readBlob(r));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename || "download";
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (error) {
      setIssue(error instanceof RequestProblem
        ? error.message
        : "Couldn’t download the file. Check the connection before retrying.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button className="btn sm" type="button" onClick={download} disabled={busy}>
        <Download size={15} aria-hidden />
        {busy ? "Preparing…" : label}
      </button>
      {issue && <span role="alert">{issue}</span>}
    </>
  );
}
