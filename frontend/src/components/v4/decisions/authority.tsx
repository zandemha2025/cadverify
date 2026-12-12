"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useAuth } from "@/components/ui/auth-provider";
import { Badge, Field, Problem, Save } from "./components";
import { useOperation } from "./data";
import {
  actions,
  inspectionBlocksApproval,
  seats,
  stamp,
  titleCase,
  utcInput,
  type Action,
  type Decision,
  type Grant,
  type History,
  type Member,
  type Review,
  type Seat,
  type Usage,
} from "./domain";

type Done = (feedback: string) => void;

function ReviewEvent({ item }: { item: Review }) {
  const label = { approve: "Approved", reject: "Rejected", withdraw: "Withdrew" }[item.action];
  return (
    <div className="desk-event">
      <b>
        {titleCase(item.seat)} · {label}
      </b>
      <p dir="auto">{item.reason}</p>
      <small>
        Member {item.actor} · {stamp(item.created_at)}
      </small>
      {item.exception_scope && <p>Exception · {item.exception_scope}</p>}
      {item.valid_until && <small>Ends {stamp(item.valid_until)}</small>}
      <details className="desk-fold">
        <summary>Signature details</summary>
        <p>
          Delegation <code>{item.grant_id}</code>
        </p>
        <p>
          Snapshot <code>{item.snapshot_hash}</code>
        </p>
      </details>
    </div>
  );
}

export function ReviewTrail({ decision }: { decision: Decision }) {
  if (!decision.reviews?.length) return <p>No reviews recorded.</p>;
  return (
    <ol className="desk-list">
      {decision.reviews.map((r) => (
        <li key={r.id}>
          <ReviewEvent item={r} />
        </li>
      ))}
    </ol>
  );
}

function ReviewForm({
  row,
  decision,
  seat,
  withdraw,
  authority,
  previous,
  refresh,
  done,
}: {
  row: Usage;
  decision: Decision;
  seat: Seat;
  withdraw: boolean;
  authority: Pick<Grant, "id" | "expires_at">;
  previous: string | null;
  refresh: (seat: Seat) => void;
  done: Done;
}) {
  const { send, busy, error } = useOperation();
  useEffect(() => {
    if (error && [401, 403, 404, 409].includes(error.status)) refresh(seat);
  }, [error, refresh, seat]);
  const [action, pick] = useState(withdraw ? "withdraw" : "");
  const [exception, setException] = useState(false);
  const inspectionHold = inspectionBlocksApproval(decision.snapshot?.quality, decision.quality);
  function review(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    if (action === "approve" && inspectionHold) return;
    const scope = action === "approve" && exception ? data.get("exception_scope") : null;
    void send(
      "/usages/" + row.id + "/decisions/" + decision.id + "/reviews",
      {
        seat,
        action,
        expected_grant_id: authority.id,
        expected_review_id: previous,
        reason: data.get("reason"),
        snapshot_hash: decision.snapshot_hash,
        expected_version: row.version,
        exception_scope: scope,
        valid_until: utcInput(data.get("valid_until")),
      },
      () =>
        done(
          action === "withdraw"
            ? "Review withdrawn. New releases require another approval."
            : titleCase(seat) + " review recorded.",
        ),
    );
  }
  return (
    <form className="desk-form" onSubmit={review}>
      <p>
        You are signing v{row.version} as the {seat} reviewer. Any release must separately pass the recipient and
        facility checks.
      </p>
      {authority.expires_at && <p>Delegation ends {stamp(authority.expires_at)}.</p>}
      <Field label={titleCase(seat) + " decision"}>
        <select value={action} onChange={(e) => pick(e.target.value)} required>
          {withdraw ? (
            <option value="withdraw">Withdraw my review</option>
          ) : (
            <>
              <option value="">Choose an action</option>
              <option value="approve" disabled={inspectionHold}>
                Approve this snapshot
              </option>
              <option value="reject">Reject and return to owner</option>
            </>
          )}
        </select>
      </Field>
      {!withdraw && inspectionHold && (
        <p className="desk-warning">
          Resolve the inspection and recalculate before approving this lot. You can still return it to the owner.
        </p>
      )}
      <Field label="Reason for review">
        <textarea required name="reason" rows={3} maxLength={2000} />
      </Field>
      {action === "approve" && (
        <>
          <label className="desk-check">
            <input type="checkbox" checked={exception} onChange={(e) => setException(e.target.checked)} />
            Time-limited exception
          </label>
          {exception && (
            <Field label="Exact scope of exception">
              <textarea name="exception_scope" required maxLength={2000} />
            </Field>
          )}
          <Field
            label="Approval ends (UTC)"
            hint="Keep the approval within your delegation. An exception always needs an end time."
          >
            <input type="datetime-local" name="valid_until" required={exception} />
          </Field>
        </>
      )}
      <label className="desk-check">
        <input type="checkbox" required key={action} />I checked the revision and snapshot{" "}
        {decision.snapshot_hash.slice(0, 12)}.
      </label>
      <Problem error={error} />
      <div>
        <Save busy={busy} label={withdraw ? "Withdraw review" : "Record review"} disabled={!action} />
      </div>
    </form>
  );
}

export function Reviews({
  row,
  decision,
  history,
  done,
  refresh,
}: {
  row: Usage;
  decision: Decision;
  history: History | null;
  refresh: () => void;
  done: Done;
}) {
  const { user } = useAuth();
  const [failed, setFailed] = useState<Seat>();
  const conflict = useCallback(
    (seat: Seat) => {
      setFailed(seat);
      refresh();
    },
    [refresh],
  );
  const latest = new Map(decision.reviews?.map((r) => [r.seat, r]));
  const hasRole = seats.some((s) => row.permissions.includes(s));
  const author =
    user &&
    ([row.owner, row.author, decision.author].includes(user.id) ||
      history?.requirements.some((r) => r.author === user.id));
  const current = row.active && decision.status !== "superseded" && !decision.snapshot?.reference_only;
  return (
    <section className="desk-panel">
      <h2>Independent reviews</h2>
      {hasRole && author && <p>Authors and owners cannot approve this use. Ask an independent reviewer.</p>}
      <ol className="desk-list">
        {seats.map((seat) => {
          const last = latest.get(seat);
          const authority = row.review_authority?.[seat];
          const mine =
            !!user && last?.actor === user.id && last.grant_id === authority?.id && last.action !== "withdraw";
          const occupied = Array.from(latest.values()).some(
            (r) => r.actor === user?.id && r.seat !== seat && r.action === "approve",
          );
          const eligible =
            current && row.permissions.includes(seat) && history && (mine || (!author && !occupied));
          const missing = decision.missing_seats.includes(seat);
          return (
            <li key={seat}>
              <div className="desk-spread">
                <h3>{titleCase(seat)}</h3>
                <Badge status={missing ? "required" : "approved"} />
              </div>
              {last ? <ReviewEvent item={last} /> : <p>No signature for this snapshot.</p>}
              {failed === seat && (
                <p role="alert" className="desk-warning">
                  Your review was not saved. Check the current signature, your delegation and the review
                  requirements before trying again.
                </p>
              )}
              {eligible && authority && (
                <details
                  className="desk-fold"
                  key={[decision.id, decision.snapshot_hash, row.version, authority.id, last?.id].join(":")}
                >
                  <summary>{mine ? "Withdraw my review" : "Review as " + seat}</summary>
                  <ReviewForm
                    row={row}
                    seat={seat}
                    decision={decision}
                    withdraw={mine}
                    authority={authority}
                    previous={last?.id ?? null}
                    refresh={conflict}
                    done={done}
                  />
                </details>
              )}
            </li>
          );
        })}
      </ol>
      <p>Past signatures remain in history. The server checks current authority on every release.</p>
    </section>
  );
}

function GrantEntry({ entry, row, name, done }: { entry: Grant; row: Usage; name: string; done: Done }) {
  const { user } = useAuth();
  const { send, error, busy } = useOperation();
  function revoke(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void send(
      "/usages/" + row.id + "/grants/" + entry.id + "/revoke",
      {
        expected_version: row.version,
        reason: new FormData(e.currentTarget).get("reason"),
      },
      () => done("Permission revoked. Copies already downloaded cannot be recalled."),
    );
  }
  return (
    <li>
      <div className="desk-spread">
        <b>
          {name} · {titleCase(entry.action)}
        </b>
        <Badge
          status={
            entry.revoked_at
              ? "revoked"
              : entry.expires_at && Date.parse(entry.expires_at) <= Date.now()
                ? "expired"
                : "granted"
          }
        />
      </div>
      <p>{entry.reason}</p>
      <small>
        Granted by member {entry.grantor} · {stamp(entry.valid_from)}
        {entry.expires_at && " to " + stamp(entry.expires_at)}
        {entry.api_key_id ? " · API key " + entry.api_key_id : ""}
      </small>
      {entry.revoked_at ? (
        <p>
          Revoked {stamp(entry.revoked_at)} · {entry.revoke_reason}
        </p>
      ) : (
        entry.user_id !== user?.id && (
          <details className="desk-fold">
            <summary>
              Revoke {entry.action} permission for {name}
            </summary>
            <form className="desk-form" onSubmit={revoke}>
              <Field label="Reason to revoke">
                <textarea name="reason" required rows={2} maxLength={2000} />
              </Field>
              <p>Withdrawing a reviewer’s access can block new supplier downloads for this use.</p>
              <Problem error={error} />
              <div>
                <Save busy={busy} label="Revoke permission" />
              </div>
            </form>
          </details>
        )
      )}
    </li>
  );
}

export function Access({
  row,
  grants,
  members,
  done,
}: {
  row: Usage;
  grants: Grant[];
  members: Member[];
  done: Done;
}) {
  const { send, error, busy } = useOperation();
  const [permission, choose] = useState<Action>("read");
  const temporary = seats.some((s) => s === permission);
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    void send(
      "/usages/" + row.id + "/grants",
      {
        expected_version: row.version,
        user_id: Number(data.get("subject")),
        action: permission,
        reason: data.get("reason"),
        expires_at: utcInput(data.get("expires_at")),
      },
      () => done(titleCase(permission) + " granted for this use."),
    );
  }
  return (
    <section className="desk-panel">
      <h2>
        Access to {row.site} · {row.duty}
      </h2>
      <p>
        Grant read first, then add a role. A reviewer needs an end date. Every reviewer must be independent of the
        authors and the other reviewers.
      </p>
      <form className="desk-form" onSubmit={save}>
        <div className="desk-grid">
          <Field label="Organization member">
            <select name="subject" required defaultValue="">
              <option value="">Choose member</option>
              {members.map((m) => (
                <option value={m.user_id} key={m.user_id}>
                  {m.label} · {m.role} · {m.user_id}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Permission">
            <select name="action" value={permission} onChange={(e) => choose(e.target.value as Action)}>
              {actions.map((a) => (
                <option value={a} key={a}>
                  {titleCase(a)}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Permission ends (UTC)"
            hint={temporary ? "Required for a reviewer" : "Use a short period for temporary duties."}
          >
            <input name="expires_at" type="datetime-local" required={temporary} />
          </Field>
          <Field label="Reason for access">
            <textarea name="reason" rows={2} maxLength={2000} required />
          </Field>
        </div>
        <Problem error={error} />
        <div>
          <Save label="Grant permission" busy={busy} />
        </div>
      </form>
      <h3>Permission history</h3>
      <ol className="desk-list">
        {[...grants].reverse().map((g) => (
          <GrantEntry
            key={g.id}
            entry={g}
            row={row}
            done={done}
            name={members.find((m) => m.user_id === g.user_id)?.label ?? "Member " + g.user_id}
          />
        ))}
      </ol>
    </section>
  );
}
