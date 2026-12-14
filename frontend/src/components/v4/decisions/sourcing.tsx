"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useAuth } from "@/components/ui/auth-provider";
import { R } from "../routes";
import { useShell } from "../shell";
import { Back, Badge, Empty, Problem, ScreenTitle, Waiting } from "./components";
import { useRead } from "./data";
import { safeId, stamp } from "./domain";
import { Contacts, AccountProof } from "./sourcing-contacts";
import { SourcingRelease } from "./sourcing-release";
import { RequestView } from "./sourcing-detail";
import { ConfirmRevoke } from "./sourcing-parts";
import { inboxPath, sentPath, sentTab, contactTab, readRequest, type Invitation } from "./sourcing-model";

function Requests({ mode }: { mode: "inbox" | "sent" | "revoke" }) {
  const buyer = mode !== "inbox";
  const items = useRead<{ invitations: Invitation[] }>(buyer ? sentPath : inboxPath);
  const rows = items.loading || items.error ? null : items.data?.invitations;
  return (
    <div className="desk-stack">
      <div className="desk-spread">
        <h2>{buyer ? "Sent requests" : "My inbox"}</h2>
        <button type="button" className="btn sm" onClick={items.retry}>
          Refresh list
        </button>
      </div>
      {items.loading && <Waiting />}
      <Problem error={items.error} retry={items.retry} />
      {rows &&
        (rows.length ? (
          <ul className="desk-panel desk-list">
            {rows.map((i) => (
              <li key={i.id} className="desk-spread">
                <div>
                  <b dir="auto">{i.title}</b>
                  <p dir="auto">{i.watermark}</p>
                  <small>
                    Expires {stamp(i.expires_at)} · Request {i.id.slice(-8)}
                    {i.previous_id ? " · Replacement" : ""}
                  </small>
                </div>
                <div className="desk-actions">
                  <Badge status={i.status} />
                  {mode === "revoke" ? (
                    i.usage_id && i.status !== "superseded" && i.status !== "revoked" && (
                      <ConfirmRevoke path={sentPath + "/" + i.id} kind="request" done={items.retry} />
                    )
                  ) : (
                    <Link className="btn sm" href={readRequest(i.id, buyer)}>
                      Open request
                    </Link>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : mode === "revoke" ? (
          <Empty title="No sent requests">
            <p>There are no requests you can revoke here.</p>
          </Empty>
        ) : buyer ? (
          <Empty title="No sent requests">
            <p>Start with a reviewed decision in the work queue. Open it and choose Review supplier access.</p>
            <Link className="btn ink" href={R.queue}>
              Open work queue
            </Link>
          </Empty>
        ) : (
          <Empty title="No active requests">
            <p>
              The buyer must approve your account and facility first. If you expected a request here, check the
              account and expiry with the buyer.
            </p>
          </Empty>
        ))}
      {!buyer && <AccountProof />}
    </div>
  );
}
export function Sourcing() {
  const params = useSearchParams();
  const { organization, uploadAccess, checkBlocked } = useShell();
  const { user } = useAuth();
  const buyer = !!(
    !checkBlocked &&
    organization &&
    ["admin", "member"].includes(organization.org_role) &&
    user &&
    ["analyst", "admin"].includes(user.role)
  );
  const admin = buyer && organization?.org_role === "admin";
  if (uploadAccess === "controlled" || uploadAccess === "paused") {
    if (!buyer)
      return (
        <Empty title="Supplier requests unavailable">
          <p>Only a buyer with release access can revoke a sent request.</p>
        </Empty>
      );
    return (
      <div className="desk-stack">
        <ScreenTitle
          title="Supplier requests"
          subtitle="You can revoke access to sent requests. The inbox, request details and new requests are unavailable."
        />
        <Requests key={uploadAccess} mode="revoke" />
      </div>
    );
  }
  const tab = params.get("tab");
  const usage = safeId(params.get("usage")),
    sent = safeId(params.get("sent")),
    received = safeId(params.get("received")),
    renew = safeId(params.get("renew"));
  const invalid =
    ["usage", "renew", "sent", "received"].some(
      (k) => params.has(k) && (!safeId(params.get(k)) || params.getAll(k).length !== 1),
    ) ||
    [usage, sent, received, tab].filter(Boolean).length > 1 ||
    (renew && !usage) ||
    params.getAll("tab").length > 1 ||
    (tab && tab !== "sent" && tab !== "contacts");
  if (invalid || user?.role === "superadmin" || (!buyer && (tab || usage || sent)) || (!admin && tab === "contacts"))
    return (
      <div className="desk-reading">
        <Back href={R.sourcing} label="Supplier requests" />
        <p className="desk-warning">
          This view is unavailable for the selected account. Check the address and your workspace permissions.
        </p>
      </div>
    );
  if (usage) return <SourcingRelease key={usage + ":" + renew} id={usage} renew={renew} admin={admin} />;
  const requestId = sent ?? received;
  if (requestId) return <RequestView key={requestId + ":" + !!sent} id={requestId} buyer={!!sent} />;
  return (
    <div className="desk-stack">
      <ScreenTitle
        title="Supplier requests"
        subtitle={
          tab === "contacts"
            ? "Verify who can receive requests for each facility. A contact’s approval and each request expire separately."
            : tab === "sent"
              ? "Requests tied to the decisions you can release in this workspace. Review a recipient’s copy or revoke their access."
              : "Your personal inbox across buyers. Only requests addressed to your account appear here."
        }
      />
      <nav aria-label="Supplier workspace" className="desk-actions">
        <Link className={tab ? "btn" : "btn ink"} href={R.sourcing} aria-current={!tab ? "page" : undefined}>
          Inbox
        </Link>
        {buyer && (
          <Link
            className={tab === "sent" ? "btn ink" : "btn"}
            href={sentTab}
            aria-current={tab === "sent" ? "page" : undefined}
          >
            Sent
          </Link>
        )}
        {admin && (
          <Link
            className={tab === "contacts" ? "btn ink" : "btn"}
            href={contactTab}
            aria-current={tab === "contacts" ? "page" : undefined}
          >
            Facility contacts
          </Link>
        )}
      </nav>
      {tab === "contacts" ? <Contacts /> : <Requests key={tab} mode={tab === "sent" ? "sent" : "inbox"} />}
    </div>
  );
}
