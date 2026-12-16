"use client";

import { useState } from "react";
import { Badge, Field, Problem, Save, Waiting } from "./components";
import { useOperation, useRead } from "./data";
import { Facts, SourceData } from "./facts";
import { resultUnknown, type Change, type Exercise, type Snapshot } from "./import-model";

type Props = { snapshot: Snapshot; simulation: Exercise; actor: number; refresh: () => void };
type Reversal = Pick<Change["statement"], "key" | "old">;

export function Simulation({ snapshot, simulation, actor, refresh }: Props) {
  const [selected, select] = useState("");
  const [reversal, reverse] = useState<Reversal | null>(null);
  const path = "/imports/" + snapshot.id + "/proposals";
  const op = useOperation();
  function open(id: string) {
    op.clear();
    reverse(null);
    select(id);
  }
  return (
    <section className="desk-panel desk-stack" aria-labelledby="exercise-title">
      <div className="desk-spread">
        <h2 id="exercise-title">Local simulation</h2>
        <Badge status="training only" />
      </div>
      {simulation.can_propose ? (
        <p>
          Practice changing one material description. Each change needs a ticket and a second administrator. This
          changes a separate training copy. It leaves the published snapshot and SAP untouched.
        </p>
      ) : (
        <p>This snapshot is historical. You can still check a stored result after a lost reply.</p>
      )}
      {simulation.proposals.length > 0 && (
        <div className="desk-selector" role="group" aria-label="Simulation tickets">
          {simulation.proposals.map((item) => (
            <button
              key={item.id}
              aria-pressed={selected === item.id}
              disabled={op.busy}
              onClick={() => open(item.id)}
            >
              <bdi>{item.ticket}</bdi> · {item.status}
            </button>
          ))}
          {simulation.can_propose && (
            <button aria-pressed={!selected} disabled={op.busy} onClick={() => open("")}>
              New proposal
            </button>
          )}
        </div>
      )}
      {selected ? (
        <Decision
          key={selected}
          path={path + "/" + selected}
          actor={actor}
          canPropose={simulation.can_propose}
          refresh={refresh}
          reverse={(change) => {
            open("");
            reverse(change);
          }}
        />
      ) : simulation.can_propose ? (
        <form
          className="desk-form"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            const fields = new FormData(e.currentTarget);
            void op.send<Change>(
              path,
              {
                digest: snapshot.digest,
                key: fields.get("key"),
                ticket: fields.get("ticket"),
                new_description: fields.get("description"),
              },
              (result) => {
                open(result.id);
                refresh();
              },
            );
          }}
        >
          {reversal && (
            <p className="desk-note">
              Confirm the prior description. Reversals require a new ticket and independent review.
            </p>
          )}
          <div className="desk-grid">
            <Field label="Material key">
              <input name="key" required dir="auto" maxLength={160} disabled={op.busy} defaultValue={reversal?.key} />
            </Field>
            <Field label="Change ticket">
              <input name="ticket" required maxLength={160} disabled={op.busy} />
            </Field>
            <Field label="Proposed description">
              <input name="description" required maxLength={160} disabled={op.busy} defaultValue={reversal?.old} />
            </Field>
          </div>
          <Problem error={op.error} />
          <div className="desk-actions">
            <Save busy={op.busy} label="Propose local change" />
          </div>
        </form>
      ) : null}
    </section>
  );
}

function Decision({
  path,
  actor,
  canPropose,
  refresh,
  reverse,
}: {
  path: string;
  actor: number;
  canPropose: boolean;
  refresh: () => void;
  reverse: (v: Reversal) => void;
}) {
  const detail = useRead<Change>(path);
  const op = useOperation();
  const [notice, notify] = useState("");
  const [reason, note] = useState("");
  const [timeout, simulateTimeout] = useState(false);
  const item = detail.data;
  if (detail.loading) return <Waiting label="Checking the signed proposal…" />;
  if (!item) return <Problem error={detail.error} retry={detail.retry} />;
  if (resultUnknown(op.error?.status))
    return (
      <div className="desk-warning" role="alert">
        <p>
          The reply was lost. Check the ticket before starting another operation. This check only reads the stored
          decision.
        </p>
        <button
          className="btn sm"
          onClick={() => {
            op.clear();
            detail.retry();
            refresh();
          }}
        >
          Check ticket status
        </button>
      </div>
    );
  const signed = item.statement,
    author = signed.actor === actor,
    unresolved = item.status === "uncertain";
  function done(result: Change) {
    if (result.status === "applied" && result.readback === result.statement.new) {
      notify("Confirmed in the training copy. Read-back matched the approved description.");
    } else if (result.status === "uncertain") {
      notify("The reply timed out. Check the stored result before making another change.");
    } else
      notify(
        result.status === "reviewed"
          ? "Review saved. The preparer must authorize the simulation."
          : "Rejection saved.",
      );
    detail.revalidate();
    refresh();
  }
  return (
    <div className="desk-stack">
      <div className="desk-spread">
        <h3>
          Ticket <bdi>{signed.ticket}</bdi>
        </h3>
        <Badge status={item.status} />
      </div>
      <Facts
        values={{
          material: signed.key,
          revision: signed.revision,
          material_record_sha256: signed.source_sha256,
          prior_description: signed.old,
          proposed_description: signed.new,
          prepared_by: signed.actor,
          reviewed_by: signed.reviewer ?? "Pending",
          ...(signed.reason ? { review_reason: signed.reason } : {}),
        }}
      />
      <SourceData label="Signed statement" value={{ statement: signed, signature: item.signature }} />
      {notice && (
        <p className={unresolved ? "desk-warning" : "desk-note"} role="status">
          {notice}
        </p>
      )}
      {item.status === "proposed" &&
        (author ? (
          <p>A different administrator must approve or reject this proposal.</p>
        ) : (
          <div className="desk-stack">
            <Field label="Review reason">
              <input maxLength={160} value={reason} onChange={(e) => note(e.target.value)} />
            </Field>
            <div className="desk-actions">
              {(["review", "reject"] as const).map((decision) => (
                <button
                  className={decision === "review" ? "btn ink" : "btn"}
                  disabled={!reason.trim() || op.busy}
                  key={decision}
                  onClick={() =>
                    void op.run(
                      () => op.submit<Change>(path + "/review", { signature: item.signature, decision, reason }),
                      done,
                    )
                  }
                >
                  {decision === "review" ? "Approve for simulation" : "Reject proposal"}
                </button>
              ))}
            </div>
          </div>
        ))}
      {(item.status === "reviewed" || unresolved) &&
        (author ? (
          <div className="desk-stack">
            {!unresolved && (
              <label className="desk-check">
                <input type="checkbox" checked={timeout} onChange={(e) => simulateTimeout(e.target.checked)} />
                Simulate a lost reply after saving the change
              </label>
            )}
            <div className="desk-actions">
              <button
                className="btn ink"
                disabled={op.busy}
                onClick={() =>
                  void op.run(
                    () =>
                      op.submit<Change>(path + "/simulate", {
                        signature: item.signature,
                        authorize_local_simulation: true,
                        simulate_timeout: !unresolved && timeout,
                      }),
                    done,
                  )
                }
              >
                {unresolved ? "Check stored result" : "Run local simulation"}
              </button>
            </div>
          </div>
        ) : (
          <p>Only the preparer can run or reconcile this simulation.</p>
        ))}
      {item.status === "applied" && canPropose && (
        <div className="desk-actions">
          <button className="btn sm" onClick={() => reverse(signed)}>
            Prepare reversal
          </button>
        </div>
      )}
      <Problem
        error={op.error}
        retry={
          op.error
            ? () => {
                op.clear();
                detail.retry();
              }
            : undefined
        }
      />
    </div>
  );
}
