"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { R } from "../routes";
import { entryUrl } from "./evidence-model";
import { Back, Badge, DownloadFile, Problem, ScreenTitle, Waiting } from "./components";
import { useRead } from "./data";
import { stamp, titleCase } from "./domain";
import { SourceData } from "./facts";
import { ConfirmRevoke, Package, Price } from "./sourcing-parts";
import { BidForm, Message } from "./sourcing-reply";
import {
  sentPath,
  inboxPath,
  sentTab,
  sourceUsage,
  canRespond,
  type RequestDetail,
  type Transfer,
} from "./sourcing-model";

function Transfers({ endpoint }: { endpoint: string }) {
  const log = useRead<{ transfers: Transfer[] }>(endpoint + "/transfers");
  return (
    <section className="desk-panel">
      <div className="desk-spread">
        <h2>Access history</h2>
        <button type="button" className="btn sm" onClick={log.retry}>
          Refresh history
        </button>
      </div>
      <p>
        Shows authorization and file delivery events recorded by ScaleCAD. A download can leave copies outside the
        workspace.
      </p>
      {log.loading && <Waiting />}
      <Problem error={log.error} retry={log.retry} />
      <ol className="desk-list">
        {log.data?.transfers.map((item) => (
          <li key={item.id}>
            <div className="desk-spread">
              <b>
                {titleCase(item.action)} · {item.outcome}
              </b>
              <small>{stamp(item.at)}</small>
            </div>
            <p>{item.actor_id ? "Account " + item.actor_id : "Actor withheld"}</p>
            {item.artifact_sha256 && (
              <small>
                SHA-256 <code>{item.artifact_sha256}</code>
              </small>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

export function RequestView({ id, buyer }: { id: string; buyer: boolean }) {
  const path = (buyer ? sentPath : inboxPath) + "/" + id;
  const data = useRead<RequestDetail>(path);
  const [notice, feedback] = useState("");
  const [closed, close] = useState(false);
  const [mode, select] = useState<"line" | "respond" | "thread" | "history">("line");
  const { retry, revalidate } = data;
  const item = data.data;
  const current = item?.invitation;
  const expires = buyer ? null : current?.expires_at;
  // Verify access when returning to a stored tab, and remove an expired recipient copy.
  useEffect(() => {
    if (!expires || closed) return;
    const refresh = () => {
      if (document.visibilityState === "visible") revalidate();
    };
    const timer = window.setTimeout(
      retry,
      Math.max(1000, Math.min(Date.parse(expires) - Date.now() + 100, 2_147_483_647)),
    );
    const restore = (e: PageTransitionEvent) => {
      if (e.persisted) retry();
    };
    window.addEventListener("pageshow", restore);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pageshow", restore);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [expires, closed, retry, revalidate]);
  const back = <Back href={buyer ? sentTab : R.sourcing} label={buyer ? "Sent requests" : "My inbox"} />;
  if (closed)
    return (
      <div className="desk-reading">
        {back}
        <p className="desk-note" role="status">
          {notice}
        </p>
      </div>
    );
  if (!item || !current)
    return (
      <div className="desk-reading">
        {back}
        {data.loading ? <Waiting /> : <Problem error={data.error} retry={retry} />}
      </div>
    );
  function done(note: string, shut = false) {
    feedback(note);
    close(shut);
    if (!shut) {
      select("thread");
      retry();
    }
  }
  const last = item.offers.at(-1);
  const reply = canRespond(current);
  const rights = current.permissions;
  const download = rights.includes("zip") || rights.includes("cad");
  return (
    <div className="desk-stack">
      {back}
      <ScreenTitle
        title={buyer ? "Sent request" : "Request for quote"}
        subtitle={current.title + " · " + current.watermark}
        actions={
          <>
            <Badge status={current.status} />
            <button type="button" className="btn sm" onClick={retry}>
              Refresh request
            </button>
          </>
        }
      />
      {notice && (
        <p role="status" className="desk-note">
          {notice}
        </p>
      )}
      {buyer && current.usage_id && (
        <div className="desk-actions">
          <Link className="btn" href={sourceUsage(current.usage_id)}>
            Compare bids
          </Link>
          {current.status === "quoted" && (
            <Link className="btn" href={entryUrl(current.usage_id, current.id)}>
              Record this bid
            </Link>
          )}
          <Link className="btn" href={sourceUsage(current.usage_id, current.id)}>
            Review replacement
          </Link>
          {current.status !== "revoked" && (
            <ConfirmRevoke path={path} kind="request" done={() => done("Request revoked.")} />
          )}
        </div>
      )}
      <div className="desk-selector" role="group" aria-label="Request sections">
        <button type="button" aria-pressed={mode === "line"} onClick={() => select("line")}>
          Shared line
        </button>
        {!buyer && reply && (
          <button type="button" aria-pressed={mode === "respond"} onClick={() => select("respond")}>
            {last ? "Correct bid" : "Make a bid"}
          </button>
        )}
        <button type="button" aria-pressed={mode === "thread"} onClick={() => select("thread")}>
          Messages and bids
        </button>
        {buyer && (
          <button type="button" aria-pressed={mode === "history"} onClick={() => select("history")}>
            Access history
          </button>
        )}
      </div>
      <div className="desk-stack" hidden={mode !== "line"}>
        <Package invitation={current} parts={item.parts} />
        {!buyer && download && (
          <div className="desk-actions">
            {rights.includes("zip") && <DownloadFile path={path + "/download.zip"} label="Download request ZIP" />}
            {rights.includes("cad") && <DownloadFile path={path + "/cad/1"} label="Download original CAD" />}
          </div>
        )}
        {!buyer && !reply && (
          <p className="desk-note">
            This copy is read only. The buyer needs to approve a replacement before you can respond.
          </p>
        )}
        <small>
          Manifest SHA-256 <code>{current.manifest_sha256}</code>
        </small>
        {buyer && <SourceData label="Approved request and permissions" value={current} />}
      </div>
      {!buyer && reply && (
        <section hidden={mode !== "respond"} className="desk-panel desk-stack">
          <h2>{last ? "Correct bid " + last.version : "New bid"}</h2>
          <BidForm request={current} line={item.parts[0]} last={last} done={done} />
        </section>
      )}
      <div hidden={mode !== "thread"} className="desk-stack">
        <section className="desk-panel">
          <h2>Bid history</h2>
          {!last && <p>No bid yet.</p>}
          <ol className="desk-list">
            {item.offers
              .slice()
              .reverse()
              .map((o) => (
                <li key={o.id}>
                  {o.id !== last?.id && <span className="desk-label">Replaced</span>}
                  <Price offer={o} />
                  {buyer && (
                    <small>
                      Offer ID <code>{o.id}</code>
                    </small>
                  )}
                </li>
              ))}
          </ol>
        </section>
        <section className="desk-panel desk-stack">
          <h2>Messages</h2>
          {item.actions.length ? (
            <ol className="desk-list">
              {item.actions.map((a) => (
                <li key={a.id}>
                  <div className="desk-spread">
                    <b>{titleCase(a.action)}</b>
                    <small>{stamp(a.submitted_at)}</small>
                  </div>
                  <p dir="auto" style={{ whiteSpace: "pre-wrap" }}>
                    {a.message}
                  </p>
                </li>
              ))}
            </ol>
          ) : (
            <p>No messages yet.</p>
          )}
          {reply ? (
            <Message buyer={buyer} request={current} quoted={!!last} done={done} />
          ) : (
            <p className="desk-note">Replies are closed.</p>
          )}
        </section>
      </div>
      {mode === "history" && buyer && <Transfers endpoint={path} />}
    </div>
  );
}
