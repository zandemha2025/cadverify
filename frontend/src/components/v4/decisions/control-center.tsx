"use client";

import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useAuth } from "@/components/ui/auth-provider";
import { useShell } from "../shell";
import { isCustomerAdmin } from "../viewer-access";
import { Empty, Problem, ScreenTitle, Waiting } from "./components";
import { useRead } from "./data";
import { explainBlocker, member, type Admin, type Context, type Policy } from "./control-model";
import { Deployment, ProfileSettings } from "./control-profile";
import { Retention, EncryptedFiles } from "./control-files";
import { Audit, Support } from "./control-access";
import "./control-styles.css";

const sections = {
  Profile: ProfileSettings,
  Deployment,
  Retention,
  "Encrypted files": EncryptedFiles,
  Support,
  Audit,
};
type Section = keyof typeof sections;

export function ControlCenter() {
  const { organization, checkBlocked } = useShell();
  const { user } = useAuth();
  if (!user || !organization) return <Waiting />;
  if (!isCustomerAdmin(user.role, organization.org_role, checkBlocked)) {
    return (
      <Empty title="Administrator access required">
        <p>
          Only a customer administrator can view controls for this organization. Ask an administrator to review
          the policy.
        </p>
      </Empty>
    );
  }
  return <Controls org={organization.org_id} actor={user.id} />;
}

function Controls({ org, actor }: { org: string; actor: number }) {
  const [selected, select] = useState<Section>("Profile");
  const [notice, notify] = useState("");
  const [revision, refresh] = useState(0);
  const [dirty, edit] = useState(false);
  const [destination, setDestination] = useState<Section | "reload" | null>(null);
  const confirmation = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const path = (route = "") =>
    "/tenant-controls" + route + (route.includes("?") ? "&" : "?") + "organization=" + encodeURIComponent(org);
  const state = useRead<Policy>(path(), revision);
  const auth = useRead<Admin>(path("/administration"), revision);
  const admin = auth.data,
    policy = state.data;
  useEffect(() => {
    if (destination) confirmation.current?.focus();
  }, [destination]);
  useEffect(() => {
    if (notice) status.current?.focus();
  }, [notice, revision]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  function change(to: Section | "reload") {
    edit(false);
    setDestination(null);
    notify("");
    if (to === "reload") refresh((n) => n + 1);
    else select(to);
  }
  function navigate(to: Section | "reload") {
    if (to === selected) return;
    if (dirty) setDestination(to);
    else change(to);
  }
  if (state.error || auth.error)
    return <Problem error={state.error || auth.error} retry={() => change("reload")} />;
  if (!admin || !policy) return <Waiting label="Checking organization permissions…" />;
  if (admin.organization !== org || admin.actor !== actor)
    return (
      <Empty title="Account changed">
        <p>Reload the page to confirm the signed-in account and organization.</p>
        <button className="btn" onClick={() => location.reload()}>
          Reload page
        </button>
      </Empty>
    );
  const owner = policy.version === 0 || policy.profile.legal_owner_id === actor;
  const checkCount =
    policy.blockers.length + " unresolved " + (policy.blockers.length === 1 ? "check" : "checks");
  const holds = policy.holds.filter((h) => !h.released_at).length;
  const ctx: Context = {
    admin,
    policy,
    owner,
    path,
    done: (message) => {
      edit(false);
      setDestination(null);
      notify(message);
      refresh((n) => n + 1);
    },
  };
  const SectionBody = sections[selected];
  return (
    <div className="control-center">
      <ScreenTitle
        title="Organization controls"
        subtitle={
          policy.version ? (
            <>
              Policy version {policy.version} · Legal owner{" "}
              <bdi>{member(admin, policy.profile.legal_owner_id)}</bdi>
            </>
          ) : (
            "Name the legal owner before you configure processing, retention or audit exports."
          )
        }
        actions={
          <button type="button" onClick={() => navigate("reload")} className="btn sm">
            <RefreshCw size={15} aria-hidden />
            Refresh
          </button>
        }
      />
      <div className="control-summary">
        <div>
          <span className="desk-label">Standard uploads</span>
          <b>
            {policy.profile.incident_hold
              ? "Paused for incident"
              : policy.profile.mode === "restricted"
                ? "Restricted"
                : "Standard policy"}
          </b>
        </div>
        <div>
          <span className="desk-label">Encrypted files</span>
          <b>{policy.blockers.length ? checkCount : "Evidence recorded"}</b>
        </div>
        <div>
          <span className="desk-label">Active legal holds</span>
          <b>{holds}</b>
        </div>
        <div>
          <span className="desk-label">Audit events</span>
          <b>{policy.events_count}</b>
        </div>
      </div>
      <nav className="desk-selector" aria-label="Control sections">
        {(Object.keys(sections) as Section[]).map((name) => (
          <button key={name} aria-pressed={selected === name} onClick={() => navigate(name)} type="button">
            {name}
          </button>
        ))}
      </nav>
      {destination && (
        <div className="desk-warning" role="alert" ref={confirmation} tabIndex={-1}>
          <p>Leave this section and discard unsaved changes?</p>
          <div className="desk-actions">
            <button className="btn" onClick={() => setDestination(null)}>
              Keep editing
            </button>
            <button className="btn" onClick={() => change(destination)}>
              Discard changes
            </button>
          </div>
        </div>
      )}
      {notice && (
        <p ref={status} className="desk-note" tabIndex={-1} role="status">
          {notice}
        </p>
      )}
      {policy.profile.incident_hold && (
        <p className="desk-warning">Incident pause active. New uploads and controlled releases are blocked.</p>
      )}
      <div className="control-layout">
        <div
          className="control-body"
          key={selected}
          onSubmitCapture={(e) => {
            const others = Array.from(e.currentTarget.querySelectorAll("form[data-modified]")).some(
              (form) => form !== e.target,
            );
            if (
              others &&
              !window.confirm("Saving this form discards changes in other forms on this page. Continue?")
            ) {
              e.preventDefault();
              e.stopPropagation();
            }
          }}
          onChangeCapture={(e) => {
            const target = e.target as Element;
            const form = target.closest("form");
            if (target.hasAttribute("data-switch-entry")) {
              const previous = target.closest("section")?.querySelector("form[data-modified]");
              if (previous && !window.confirm("Discard the unsaved changes to this entry?")) {
                e.stopPropagation();
                return;
              }
              previous?.removeAttribute("data-modified");
              edit(!!e.currentTarget.querySelector("form[data-modified]"));
            }
            if (form) {
              form.dataset.modified = "true";
              edit(true);
              notify("");
            }
          }}
        >
          {policy.version === 0 && !["Profile", "Support", "Audit"].includes(selected) ? (
            <Empty title="Set a legal owner first">
              <button className="btn" onClick={() => navigate("Profile")}>
                Go to profile
              </button>
            </Empty>
          ) : (
            <SectionBody {...ctx} />
          )}
        </div>
        <aside className="desk-panel">
          <h2>File readiness</h2>
          <p>
            Encrypted uploads need deployment evidence, matching regions and retention rules. This check does
            not certify the deployment.
          </p>
          {policy.blockers.length > 0 && (
            <details className="desk-fold">
              <summary>Review {checkCount}</summary>
              <ul className="control-checks">
                {policy.blockers.map((item) => (
                  <li key={item}>{explainBlocker(item)}</li>
                ))}
              </ul>
            </details>
          )}
          <div className="desk-source">
            <b>Configured region</b>
            <span>{admin.region || "Unknown"}</span>
          </div>
          <div className="desk-source">
            <b>Dedicated restrictions</b>
            <span>{admin.dedicated_restrictions ? "Enabled" : "Off"}</span>
          </div>
          <div className="desk-source">
            <b>Current upload key for this region</b>
            <span>{admin.key_available ? "Available" : "Unavailable"}</span>
          </div>
          <div className="desk-source">
            <b>Shared CAD limits per organization</b>
            <span>
              {admin.capacity.state === "enabled"
                ? admin.capacity.slots + " slots · " + admin.capacity.memory_mib + " MiB"
                : admin.capacity.state === "off"
                  ? "Off"
                  : "Configuration error"}
            </span>
          </div>
          <div className="desk-source">
            <b>Optional services permitted by deployment</b>
            <span>{admin.processors_enabled.join(", ") || "None"}</span>
          </div>
          <p>Tenant and account rules can restrict this list further.</p>
        </aside>
      </div>
    </div>
  );
}
