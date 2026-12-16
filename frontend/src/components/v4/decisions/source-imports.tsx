"use client";

import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/components/ui/auth-provider";
import { useShell } from "../shell";
import { Badge, Empty, Problem, ScreenTitle, Waiting } from "./components";
import { useRead } from "./data";
import { stamp } from "./domain";
import { ImportForm } from "./import-form";
import { ImportReview } from "./import-review";
import { Worksheet } from "./import-worksheet";
import type { Sheet } from "./import-worksheet-model";
import { WorksheetReview } from "./import-worksheet-review";
import { batchState, blank, hasImportChanges, labels, type Batch, type Draft } from "./import-model";

type Screen = "history" | "upload" | "review" | "worksheet" | "result";
type HistoryBatch = Batch | (Omit<Batch, "source"> & { source: "worksheet" });
const titles = {
  history: "Source imports",
  upload: "Preview a file",
  review: "Review import",
  worksheet: "Check a spreadsheet",
  result: "Worksheet result",
};
const historyLabels = { ...labels, worksheet: "Worksheet" };
const pageSize = 12;

export function SourceImports() {
  const { organization } = useShell();
  const { user } = useAuth();
  if (!organization || !user) return <Waiting />;
  if (organization.org_role !== "admin" || user.role === "viewer" || user.role === "superadmin")
    return (
      <Empty title="Administrator access required">
        <p>Ask an administrator in your organization to import or review a source file.</p>
      </Empty>
    );
  return <Imports key={organization.org_id + ":" + user.id} actor={user.id} />;
}

function Imports({ actor }: { actor: number }) {
  const [screen, show] = useState<Screen>("history");
  const [draft, edit] = useState<Draft | null>(null);
  const [offset, move] = useState(0);
  const [active, select] = useState("");
  const [staged, link] = useState("");
  const [dirty, mark] = useState(false);
  const [prior, correct] = useState<Sheet | null>(null);
  const target = useRef<HTMLDivElement>(null);
  const visiting = useRef(false);
  const list = useRead<{ imports: HistoryBatch[]; more: boolean }>(
    screen === "history" ? "/imports?limit=" + pageSize + "&offset=" + offset : null,
  );
  useEffect(() => {
    if (visiting.current && target.current) {
      target.current.focus({ preventScroll: true });
      target.current.scrollIntoView({ behavior: "instant", block: "start" });
      visiting.current = false;
    }
  }, [screen, offset, active]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  function go(to: Screen) {
    visiting.current = true;
    if (to === "history") list.retry();
    show(to);
  }
  function open(id: string) {
    select(id);
    go("review");
  }
  function worksheet(seed: Sheet | null) {
    correct(seed);
    go("worksheet");
  }
  function result(id: string) {
    mark(false);
    correct(null);
    select(id);
    move(0);
    go("result");
  }
  function form() {
    if (!draft) edit(blank());
    go("upload");
  }
  return (
    <div className="desk-reading" tabIndex={-1} ref={target}>
      <ScreenTitle
        title={titles[screen]}
        subtitle={
          screen === "history"
            ? "Reconcile a file export with the last complete snapshot. These records stay in ScaleCAD."
            : null
        }
        actions={
          screen === "history" ? (
            <>
              <button className="btn sm" onClick={list.retry}>
                Refresh history
              </button>
              <button className="btn ink" onClick={form}>
                {draft ? "Resume draft" : "New import"}
              </button>
            </>
          ) : screen === "review" || screen === "result" ? (
            <>
              <button className="btn sm" onClick={() => go("history")}>
                Import history
              </button>
              {screen === "review" && active === staged && draft && (
                <button className="btn sm" onClick={form}>
                  Edit and preview again
                </button>
              )}
            </>
          ) : null
        }
      />
      {screen === "history" && (
        <>
          {list.loading && <Waiting />}
          <Problem error={list.error} retry={list.retry} />
          {list.data && (
            <div className="desk-stack">
              {draft && (
                <div className="desk-note desk-spread">
                  <p>One draft is in this tab. Leaving the page clears the draft.</p>
                  <button
                    className="btn sm"
                    onClick={() => {
                      edit(null);
                      link("");
                      mark(false);
                    }}
                  >
                    Discard draft
                  </button>
                </div>
              )}
              {!draft && (
                <div className="desk-panel desk-stack">
                  <h2>Working from a spreadsheet?</h2>
                  <p>
                    Use your spreadsheet to find stock shortages or calculate how many pairs to start.
                    No supplier prices needed.
                  </p>
                  <div className="desk-actions">
                    <button className="btn sm" onClick={() => worksheet(null)}>
                      Check a spreadsheet
                    </button>
                  </div>
                </div>
              )}
              {list.data.imports.length === 0 ? (
                <Empty title="No imports yet">
                  <p>
                    Choose {draft ? "Resume draft" : "New import"} to review a CSV or JSON export from your
                    system. You can upload a file or paste its contents.
                  </p>
                </Empty>
              ) : (
                <>
                  {list.data.imports.map((item) => (
                    <article className="desk-panel" key={item.id}>
                      <div className="desk-spread">
                        <h2>
                          {historyLabels[item.source]} · <bdi>{item.cursor}</bdi>
                        </h2>
                        <Badge
                          status={
                            item.source === "worksheet"
                              ? item.counts.rejected
                                ? "blocked"
                                : "unverified"
                              : batchState(item)
                          }
                        />
                      </div>
                      <p>
                        {item.training && <strong>Fictional sample · </strong>}
                        {item.source === "worksheet" ? "Data as of " : "Exported "}
                        <bdi dir="ltr">
                          {item.source === "worksheet" ? item.as_of.slice(0, 10) : stamp(item.as_of)}
                        </bdi>{" "}
                        · {item.counts.received} rows · {item.counts.rejected} rejected
                      </p>
                      <div className="desk-spread">
                        <small>
                          Previewed <bdi dir="ltr">{stamp(item.created_at)}</bdi>
                        </small>
                        <button
                          className="btn sm"
                          onClick={() => (item.source === "worksheet" ? result(item.id) : open(item.id))}
                        >
                          Review {historyLabels[item.source]} ·{" "}
                          <bdi dir="ltr">{item.digest.slice(0, 10)}</bdi>
                        </button>
                      </div>
                    </article>
                  ))}
                </>
              )}
              {(offset > 0 || list.data.more) && (
                <nav className="desk-spread" aria-label="Import pages">
                  <button
                    className="btn sm"
                    disabled={!offset}
                    onClick={() => {
                      visiting.current = true;
                      move(offset - pageSize);
                    }}
                  >
                    Newer imports
                  </button>
                  <span>Page {1 + offset / pageSize}</span>
                  <button
                    className="btn sm"
                    disabled={!list.data.more}
                    onClick={() => {
                      visiting.current = true;
                      move(offset + pageSize);
                    }}
                  >
                    Older imports
                  </button>
                </nav>
              )}
            </div>
          )}
        </>
      )}
      {screen === "worksheet" && (
        <Worksheet
          prior={prior}
          done={result}
          cancel={() => {
            mark(false);
            correct(null);
            go("history");
          }}
          mark={mark}
        />
      )}
      {screen === "result" && <WorksheetReview id={active} key={active} open={result} correct={worksheet} />}
      {screen === "upload" && draft && (
        <ImportForm
          draft={draft}
          edit={(next) => {
            edit(next);
            mark(hasImportChanges(next));
          }}
          review={(batch) => {
            if (batch.training && !draft.training) edit({ ...draft, training: true });
            mark(false);
            move(0);
            link(batch.id);
            open(batch.id);
          }}
          cancel={() => go("history")}
        />
      )}
      {screen === "review" && (
        <ImportReview
          id={active}
          key={active}
          actor={actor}
          onChange={() => {
            if (active === staged) {
              edit(null);
              link("");
              mark(false);
            }
          }}
        />
      )}
    </div>
  );
}
