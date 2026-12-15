"use client";

import Link from "next/link";
import { unitDollars } from "../measurements";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, Bookmark, ChevronRight, Filter, MapPin, Plus, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useAuth } from "@/components/ui/auth-provider";
import { R } from "../routes";
import { useShell } from "../shell";
import { isCustomerAdmin } from "../viewer-access";
import { Badge, Empty, Field, Problem, ScreenTitle, Waiting } from "./components";
import { useRead } from "./data";
import { useUsageRefresh } from "./use-usage-refresh";
import {
  actions,
  age,
  dueLabel,
  queueQuery,
  reasons,
  safeId,
  states,
  titleCase,
  validHash,
  type Queue,
  type Usage,
} from "./domain";
import { Register } from "./requirements";
import { RecordView } from "./record";
import { BatchPrices } from "./batch-prices";

const PAGE = 50;
const fields = ["program", "site", "role", "status", "reason", "due_before", "owner"] as const;

function listUrl(criteria: string, offset = 0) {
  const params = new URLSearchParams(criteria);
  const mesh = params.get("mesh_hash");
  params.delete("mesh_hash");
  if (mesh) params.set("part", mesh);
  if (offset > 0) params.set("offset", String(offset));
  return R.queue + (params.size ? "?" + params : "");
}

function Filters({ criteria }: { criteria: string }) {
  const router = useRouter();
  const { user } = useAuth();
  const { organization } = useShell();
  const key = "decision-filter/" + organization?.org_id + "/" + user?.id;
  const form = useRef<HTMLFormElement>(null);
  const [message, setMessage] = useState("");
  const source = new URLSearchParams(criteria);
  const part = source.get("mesh_hash");
  function query() {
    const params = new URLSearchParams();
    const data = new FormData(form.current!);
    for (const key of fields) {
      const value = data.get(key)?.toString().trim();
      if (value) params.set(key, value);
    }
    return params;
  }
  function apply(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const params = query();
    if (part) params.set("part", part);
    router.replace(listUrl(queueQuery(params.toString())), { scroll: false });
  }
  function bookmark(operation: "save" | "open" | "clear") {
    try {
      if (operation === "save") {
        sessionStorage.setItem(key, query().toString());
        setMessage("Filters saved for this tab. The file and selection stay separate.");
      } else if (operation === "clear") {
        sessionStorage.removeItem(key);
        setMessage("Saved filters cleared.");
      } else {
        const saved = sessionStorage.getItem(key);
        if (!saved) {
          setMessage("No filters saved in this tab.");
          return;
        }
        const params = new URLSearchParams(saved);
        if (part) params.set("part", part);
        router.replace(listUrl(queueQuery(params.toString())), { scroll: false });
        setMessage("Saved filters applied.");
      }
    } catch {
      setMessage("This browser can’t store filters for the tab.");
    }
  }
  return (
    <details className="desk-filters" open={fields.some((k) => source.has(k))}>
      <summary>
        <Filter size={15} aria-hidden />
        Filters {fields.some((k) => source.has(k)) && "in use"}
      </summary>
      <form ref={form} onSubmit={apply}>
        <div className="desk-grid">
          <Field label="Program">
            <input name="program" maxLength={160} defaultValue={source.get("program") ?? ""} />
          </Field>
          <Field label="Site">
            <input name="site" maxLength={160} defaultValue={source.get("site") ?? ""} />
          </Field>
          <Field label="My role">
            <select name="role" defaultValue={source.get("role") ?? ""}>
              <option value="">All roles</option>
              {actions.map((a) => (
                <option value={a} key={a}>
                  {titleCase(a)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Status">
            <select name="status" defaultValue={source.get("status") ?? ""}>
              <option value="">All statuses</option>
              {states.map((s) => (
                <option value={s} key={s}>
                  {titleCase(s)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Reason">
            <select name="reason" defaultValue={source.get("reason") ?? ""}>
              <option value="">All reasons</option>
              {Object.entries(reasons).map(([key, label]) => (
                <option value={key} key={key}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Due on or before">
            <input type="date" name="due_before" defaultValue={source.get("due_before") ?? ""} />
          </Field>
          <label className="desk-check">
            <input
              name="owner"
              type="checkbox"
              value={user?.id}
              defaultChecked={!!user && source.get("owner") === String(user.id)}
            />
            Only records I own
          </label>
        </div>
        <div className="desk-actions">
          <button className="btn ink" type="submit">
            Apply filters
          </button>
          <Link className="btn" href={part ? R.uses(part) : R.queue}>
            Reset
          </Link>
          <button type="button" className="btn sm" onClick={() => bookmark("save")}>
            <Bookmark size={15} aria-hidden />
            Save filters in tab
          </button>
          <button type="button" className="btn sm" onClick={() => bookmark("open")}>
            Use saved filters
          </button>
          <button type="button" className="btn ghost sm" onClick={() => bookmark("clear")}>
            Forget filters
          </button>
        </div>
        {message && <p role="status">{message}</p>}
      </form>
    </details>
  );
}

function Row({ row, url, showAction }: { row: Usage; url: string; showAction: boolean }) {
  const price = row.estimate?.unit_cost_usd;
  return (
    <Link className="desk-row" href={url} prefetch={false} data-entry={row.id}>
      <span>
        <b dir="auto">{row.design.part_number}</b>{" "}
        <small>
          Rev {row.design.revision} · v{row.version}
        </small>
        <span className="desk-sub" dir="auto">
          {row.program} · {row.site} · {row.duty}
        </span>
        <span className="desk-sub" dir="auto">
          {row.occurrence} · {row.variant}
        </span>
      </span>
      <span>
        <Badge status={row.status} />
        <span className="desk-sub">{row.reason}</span>
      </span>
      <span>
        <b dir="auto">
          {row.assignee_label ?? (row.assignee === row.owner ? row.owner_label : "Member " + row.assignee)}
        </b>
        <span className="desk-sub">{dueLabel(row.due_date)}</span>
        <small>
          {row.source} · {age(row.source_time)}
        </small>
      </span>
      <span className="desk-amount">
        <b>{unitDollars(price)}</b>
        <small>
          {price == null
            ? row.price_reason || "No current estimate"
            : "USD each · " + row.estimate?.quantity + " units"}
        </small>
      </span>
      <span className="desk-next">
        {showAction ? row.next_action : "View decision"}
        <ChevronRight size={17} aria-hidden />
      </span>
    </Link>
  );
}

export function DecisionQueue() {
  const params = useSearchParams();
  const { organization, uploadAccess, checkBlocked } = useShell();
  const { user } = useAuth();
  const router = useRouter();
  const query = queueQuery(params.toString());
  const offset = Math.max(0, Math.min(1_000_000, Number.parseInt(params.get("offset") ?? "0", 10) || 0));
  const part = new URLSearchParams(query).get("mesh_hash");
  const usageId = safeId(params.get("usage"));
  const batch = params.get("batch") === "1";
  const creating = params.get("new") === "1";
  const controlled = uploadAccess === "controlled";
  const canCreate = !controlled && isCustomerAdmin(user?.role, organization?.org_role, checkBlocked);
  const access = [controlled, checkBlocked ? "viewer" : organization?.org_role].join(":");
  const base = listUrl(query, offset);
  const selected = (key: string) => base + (base.includes("?") ? "&" : "?") + key;
  const returnTo = useRef({ id: "", y: 0 });
  useEffect(() => {
    if (usageId) returnTo.current.id = usageId;
  }, [usageId]);
  const restore = useCallback((node: HTMLElement): "missing" | undefined => {
    const { id, y } = returnTo.current;
    if (!id) return;
    returnTo.current = { id: "", y: 0 };
    const row = node.querySelector<HTMLElement>('[data-entry="' + id + '"]');
    if (!row) return "missing";
    row.focus({ preventScroll: true });
    window.scrollTo(0, y);
    if (row.getBoundingClientRect().bottom > innerHeight || row.getBoundingClientRect().top < 0)
      row.scrollIntoView({ block: "center" });
  }, []);
  function goToRecord(row: Usage) {
    router.replace(selected("usage=" + encodeURIComponent(row.id)));
  }
  const invalid = params.has("part") && (!validHash(part) || params.getAll("part").length !== 1);
  if (invalid || (params.has("usage") && !usageId))
    return (
      <Empty title="Invalid record link">
        <Link href={R.queue}>Open the queue</Link>
      </Empty>
    );
  if ((creating && !canCreate) || (batch && (controlled || checkBlocked)))
    return (
      <Empty title={creating ? "Registration unavailable" : "Calculation unavailable"}>
        <p>
          {controlled
            ? "You can review existing uses in this workspace. New uses and calculations are unavailable."
            : checkBlocked || "An administrator can register a use."}
        </p>
        <Link href={base}>Return to queue</Link>
      </Empty>
    );
  if (creating) return <Register key={part ?? "new"} hash={part} back={base} created={goToRecord} />;
  if (usageId) return <RecordView key={usageId + ":" + access} id={usageId} back={base} created={goToRecord} />;
  // Keep the return position across screens, never the list of authorized rows.
  return (
    <QueuePage
      key={(batch ? "batch:" : "queue:") + access}
      {...{ query, offset, base, part, canCreate, batch, restore }}
      remember={() => {
        returnTo.current.y = window.scrollY;
      }}
      select={selected}
    />
  );
}

type PageProps = {
  query: string;
  offset: number;
  base: string;
  part: string | null;
  canCreate: boolean;
  batch: boolean;
  restore: (node: HTMLElement) => "missing" | undefined;
  remember: () => void;
  select: (key: string) => string;
};

function focusResult(node: HTMLElement | null) {
  if (!node) return;
  node.focus({ preventScroll: true });
  node.scrollIntoView({ block: "center" });
}

function QueuePage({ query, offset, base, part, canCreate, batch, remember, restore, select }: PageProps) {
  const { uploadAccess, checkBlocked } = useShell();
  const controlled = uploadAccess === "controlled";
  const canCalculate = !controlled && !checkBlocked;
  const list = useRead<Queue>("/usages?limit=" + PAGE + "&offset=" + offset + (query ? "&" + query : ""));
  const rows = list.data;
  const [missing, setMissing] = useState(false);
  const openFirst = useRef(false);
  const ready = useCallback(
    (node: HTMLElement | null) => {
      if (!node) {
        setMissing(false);
      } else if (openFirst.current) {
        openFirst.current = false;
        focusResult(node.querySelector<HTMLElement>("[data-entry], .desk-empty a"));
      } else if (restore(node) === "missing") {
        setMissing(true);
      }
    },
    [restore],
  );
  useUsageRefresh(rows?.items ?? null, list.revalidate, batch);
  const total = rows?.count ?? 0;
  const canBatch = canCalculate && rows?.items.some((r) => r.permissions.includes("write") && r.active);
  if (batch) {
    if (list.loading) return <Waiting />;
    if (list.error) return <Problem error={list.error} retry={list.retry} />;
    if (!rows || !canBatch)
      return (
        <Empty title="No editable uses on this page">
          <Link href={base}>Return to queue</Link>
        </Empty>
      );
    return <BatchPrices key={base} items={rows.items} back={base} revalidate={list.revalidate} />;
  }
  const create = canCreate ? (
    <Link className="btn ink" href={select("new=1")}>
      <Plus size={16} aria-hidden />
      Register a use
    </Link>
  ) : null;
  return (
    <section onClickCapture={remember} ref={rows ? ready : undefined}>
      <ScreenTitle
        title="Decision queue"
        subtitle={
          rows
            ? total + (total === 1 ? " use" : " uses") + " within your access"
            : "Work by program, site and revision"
        }
        actions={
          <>
            <button type="button" className="btn" onClick={list.retry} disabled={list.loading}>
              <RefreshCw size={15} aria-hidden />
              Refresh
            </button>
            {create}
            {canBatch && (
              <Link className="btn" href={select("batch=1")}>
                Calculate selected uses
              </Link>
            )}
          </>
        }
      />
      {controlled && (
        <p className="desk-note">You can review existing uses. New uses and calculations are unavailable.</p>
      )}
      {part && (
        <div className="desk-note">
          <MapPin size={16} aria-hidden />
          One file <code>{part.slice(0, 12)}</code>
          <Link href={R.queue}>All files</Link>
        </div>
      )}
      <Filters key={query} criteria={query} />
      <Problem error={list.error} retry={list.retry} />
      {list.loading && <Waiting />}
      {rows && missing && (
        <div className="desk-note" role="status" tabIndex={-1} ref={focusResult}>
          <span>The use you opened is no longer on this page. The queue or your access may have changed.</span>
          {offset > 0 && rows.items.length > 0 && (
            <Link
              href={listUrl(query)}
              onNavigate={() => {
                openFirst.current = true;
              }}
            >
              Open the first matching page
            </Link>
          )}
        </div>
      )}
      {rows && total > 0 && offset >= total && (
        <Empty title="No more uses on this page">
          <p>
            Your filters still match {total} {total === 1 ? "use" : "uses"}.
          </p>
          <Link className="btn" href={listUrl(query, Math.floor((total - 1) / PAGE) * PAGE)}>
            Open the last matching page
          </Link>
        </Empty>
      )}
      {rows && total === 0 && (
        <Empty title={query || offset ? "No matching uses" : "No decisions waiting"}>
          {(query || offset) ? (
            <p>
              Check the filters or <Link href={R.queue}>show all permitted uses</Link>.
            </p>
          ) : null}
          {!controlled && !query && !offset && (
            <p>
              Start with a saved part. Each program, site and duty has its own requirements, costing and review
              history.
            </p>
          )}
          {!controlled && (
            <div className="desk-actions">
              <Link className="btn" href={R.records}>
                Browse cost records
              </Link>
              <Link className="btn" href={R.plan}>
                Check quantities <ArrowRight size={15} aria-hidden />
              </Link>
            </div>
          )}
          {!canCreate && <p>Ask your administrator to grant access to the use you need.</p>}
        </Empty>
      )}
      {!!rows?.items.length && (
        <div className="desk-panel desk-table">
          <div className="desk-row desk-table-head" aria-hidden="true">
            <span>Part and use</span>
            <span>Review</span>
            <span>Assignee and due date</span>
            <span>Unit estimate</span>
            <span>Next action</span>
          </div>
          {rows.items.map((row) => (
            <Row key={row.id} row={row} url={select("usage=" + encodeURIComponent(row.id))} showAction={canCalculate} />
          ))}
        </div>
      )}
      {!!rows?.items.length && (offset > 0 || total > PAGE) && (
        <nav className="desk-actions" aria-label="Queue pages">
          {offset > 0 && <Link href={listUrl(query, Math.max(0, offset - PAGE))}>Previous</Link>}
          <small>
            {offset + 1}–{Math.min(total, offset + PAGE)} of {total}
          </small>
          {offset + PAGE < total && <Link href={listUrl(query, offset + PAGE)}>Next</Link>}
        </nav>
      )}
    </section>
  );
}
