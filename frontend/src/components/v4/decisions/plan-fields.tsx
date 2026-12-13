"use client";

import { useState, useRef, useImperativeHandle, type Ref, type FormEvent } from "react";
import { exercises, formValue, moneyFields, type Control, type Group, type Kind } from "./plan-exercises";
import { StockChange, OccurrenceChange } from "./plan-changes";
import { ShiftChange } from "./plan-shift";
import { Trial, applyTrial } from "./plan-trial";
import { Field, Save } from "./components";
import { titleCase } from "./domain";
import {
  applyEdits,
  editableCalendar,
  applyWindow,
  addStockMovement,
  editOccurrence,
  type EditField,
  nextException,
  fromMinor,
  readPath,
  rowsAt,
  type Change,
  type Exception,
  type Inputs,
  type Path,
  type Simulation,
} from "./simulation";

type Props = {
  fieldRef: Ref<EditField>;
  plan: Simulation;
  savedVersion?: number;
  preview: (values: Inputs) => void;
  mark: () => void;
  dirty: boolean;
  busy: boolean;
};
const read = (data: FormData, k: string) => String(data.get(k) ?? "").trim();

function controls({ inputs, sector }: Simulation) {
  const groups: Group[] = [];
  function group(label: string, hint?: string, pageSize?: number) {
    const fields: Control[] = [];
    groups.push({ label, hint, pageSize, fields });
    return (path: Path, label: string, kind: Kind = "count", allowUnknown = false, options?: string[]) => {
      if (readPath(inputs, path) !== undefined) fields.push({ path, label, kind, allowUnknown, options });
    };
  }
  if (sector === "spares") {
    const main = group(
      "Inventory and demand",
      "Use days from the start of this exercise. A later receipt can hide a shortage in the closing balance.",
    );
    main(["spares", "stock", "on_hand"], "Pieces on hand");
    main(["spares", "stock", "reserved"], "Reserved pieces");
    const totals = group(
      "Source stock totals",
      "Use the separate movement extract. Opening and closing counts cover free pieces after holds. Duplicate rows with the same ID and content count once.",
    );
    totals(["spares", "source", "movement_count"], "Source movement count");
    totals(["spares", "source", "opening_units"], "Source opening pieces", "integer");
    totals(["spares", "source", "closing_units"], "Source closing pieces", "integer");
    totals(["spares", "stock", "location"], "Stock location", "text", true);
    const seenMovements = new Set<unknown>();
    rowsAt(inputs, ["spares", "movements"]).forEach((r, i) => {
      const repeated = seenMovements.has(r.id);
      seenMovements.add(r.id);
      const prefix = titleCase(String(r.id)) + (repeated ? " repeat · row " + (i + 1) : "");
      totals(["spares", "movements", i, "location"], prefix + " location", "text", true);
      main(["spares", "movements", i, "day"], prefix + " day");
      main(["spares", "movements", i, "quantity"], prefix + " change in pieces", "integer");
    });
    const capacity = group(
      "Capacity and cost",
      readPath(inputs, ["spares", "calendar"])
        ? "Use the physical site ID for these shifts. Check the windows and transport time before changing sites."
        : "Leave the price blank to compare the break-even point without a supplier quote.",
    );
    capacity(["spares", "calendar", "site"], "Capacity calendar site", "text", true);
    capacity(["spares", "calendar", "transport_min"], "Transport minutes", "count");
    for (const key of Object.keys((readPath(inputs, ["spares", "free_minutes"]) as Inputs) ?? {}))
      capacity(["spares", "free_minutes", key], titleCase(key) + " free minutes", "count", true);
    const currency = String(readPath(inputs, ["spares", "cost", "currency"]) ?? "USD");
    for (const [key, label] of [
      ["price_cents", "Assumed unit price"],
      ["baseline_cents", "Baseline for the lot"],
      ["freight_cents", "Freight"],
      ["qualification_cents", "Qualification"],
    ]) {
      capacity(["spares", "cost", key], label + " · " + currency, "amount", true);
    }
    const jobs = group(
      "Job durations",
      "The simple exercise opens each station at minute zero. Each job uses its stations together, then frees each station as its work ends.",
    );
    rowsAt(inputs, ["spares", "jobs"]).forEach((job, i) => {
      for (const key of Object.keys(job))
        jobs(["spares", "jobs", i, key], "Job " + (i + 1) + " · " + key + " minutes", "count", true);
    });
    const plant = group(
      "Facility eligibility",
      "Approval must cover this commodity, site and day. Changing a field here only changes the exercise.",
    );
    plant(["spares", "commodity"], "Required commodity", "text");
    plant(["spares", "review_day"], "Review day");
    rowsAt(inputs, ["spares", "plants"]).forEach((r, i) => {
      plant(["spares", "plants", i, "approved_for"], r.name + " approved commodity", "text", true);
      plant(["spares", "plants", i, "valid_through"], r.name + " valid through day", "count", true);
      plant(["spares", "plants", i, "status"], r.name + " status", "choice", false, [
        "active",
        "suspended",
        "revoked",
        "denied",
        "unknown",
      ]);
    });
  } else {
    const main = group(
      "Good pairs and available time",
      "Yield applies separately to each size. Unknown yield means the plan needs review.",
    );
    for (const size of Object.keys((readPath(inputs, ["tooling", "accepted_pairs"]) as Inputs) ?? {}))
      main(["tooling", "accepted_pairs", size], "Good pairs · " + size);
    main(["tooling", "paired_yield_percent"], "Paired yield (%)", "count", true);
    main(["tooling", "shift_min"], "Shift minutes");
    main(["tooling", "committed_min"], "Committed minutes");
    main(["tooling", "target_cents_per_pair"], "Target per pair · USD", "amount");
    const options = group(
      "Tool life and alternatives",
      "Each fee applies once. A zero charge means no extra cost. Clear a charge to test an unknown amount.",
    );
    options(["tooling", "minutes_per_start"], "Minutes per start");
    options(["tooling", "cost_cents_per_start"], "Cost per start · USD", "amount");
    options(["tooling", "setup_cents_per_size"], "Setup cost per size · USD", "amount");
    options(["tooling", "tool", "counter"], "Recorded cycles");
    options(["tooling", "tool", "reserved"], "Reserved cycles");
    options(["tooling", "tool", "rated"], "Rated life in cycles");
    options(["tooling", "setup_min_per_size"], "Setup minutes per size");
    rowsAt(inputs, ["tooling", "options"]).forEach((r, i) => {
      const prefix = titleCase(String(r.action));
      if (!r.fee_included)
        options(["tooling", "options", i, "fee_cents"], prefix + " fee · USD", "amount", true);
      if (!(Array.isArray(r.included) && r.included.includes("freight")))
        options(
          ["tooling", "options", i, "charges", "freight"],
          prefix + " additional freight · USD",
          "amount",
          true,
        );
      options(["tooling", "options", i, "stop_min"], prefix + " stopped minutes");
      options(["tooling", "options", i, "available_cycles"], prefix + " cycles available");
    });
    const evidence = group(
      "Facility, transfer and evidence",
      "Apply the trial to the specified facility, lot, edition and run date.",
    );
    evidence(["tooling", "facility", "run_day"], "Planned run day");
    evidence(["tooling", "facility", "site"], "Requested facility", "text");
    evidence(["tooling", "facility", "line"], "Requested line", "text");
    evidence(["tooling", "facility", "status"], "Facility status", "choice", false, [
      "active",
      "suspended",
      "revoked",
      "unknown",
    ]);
    evidence(["tooling", "transfer", "insert"], "Insert revision", "text");
    evidence(["tooling", "transfer", "state"], "Transfer state", "choice", false, [
      "received",
      "pending",
      "in_transit",
      "returned",
      "cancelled",
    ]);
    evidence(["tooling", "applicability", "formulation"], "Material formulation revision", "text");
    evidence(["tooling", "applicability", "colorant"], "Colorant", "text");
    evidence(["tooling", "applicability", "edition"], "Required list edition", "text");
    evidence(["tooling", "facility", "expires"], "Facility approval ends on day");
    evidence(["tooling", "applicability", "lot"], "Lot under review", "text");
    evidence(["tooling", "transfer", "first_article"], "First article", "choice", true, ["pass", "fail"]);
    rowsAt(inputs, ["tooling", "evidence"]).forEach((r, i) => {
      const prefix = r.list + " · " + String(r.reference ?? i + 1);
      evidence(["tooling", "evidence", i, "result"], prefix + " result", "choice", true, ["pass", "fail"]);
      evidence(["tooling", "evidence", i, "expires"], prefix + " expiry day");
    });
  }
  exercises(inputs, group);
  const jobs = group(
    "Shared schedule",
    "Minutes count from the start of day 1. Calendar windows, reservations and jobs all use this origin.",
  );
  const calendars = readPath(inputs, ["portfolio", "calendars"]) as Record<string, number[][]>;
  for (const [resource, windows] of Object.entries(calendars)) {
    windows.forEach((_, i) => {
      for (const [index, label] of ["start", "end"].entries())
        jobs(
          ["portfolio", "calendars", resource, i, index],
          titleCase(resource) + " window " + (i + 1) + " " + label,
        );
    });
  }
  rowsAt(inputs, ["portfolio", "commitments"]).forEach((r, i) => {
    for (const key of ["start", "end"])
      jobs(["portfolio", "commitments", i, key], r.resource + " reservation " + (i + 1) + " " + key);
  });
  rowsAt(inputs, ["portfolio", "jobs"]).forEach((r, i) => {
    jobs(["portfolio", "jobs", i, "minutes"], r.id + " duration");
    jobs(["portfolio", "jobs", i, "ready"], r.id + " earliest start");
    jobs(["portfolio", "jobs", i, "material_ready"], r.id + " material ready minute", "count", true);
    jobs(["portfolio", "jobs", i, "due"], r.id + " due minute");
    jobs(["portfolio", "jobs", i, "priority"], r.id + " priority (lower first)");
  });
  const money = group(
    "Spend and finance",
    "Keep one currency for comparable lines. A modeled difference is a scenario, never a booked saving.",
  );
  const currency = String(readPath(inputs, ["portfolio", "ledger", "currency"]) ?? "");
  money(["portfolio", "ledger", "units"], "Received units");
  money(["portfolio", "ledger", "returned"], "Returned units");
  for (const [key, label] of [
    ["baseline_each", "Baseline per accepted unit"],
    ["invoice_cents", "Invoice total"],
    ["setup_cents", "Setup for the order"],
    ["credit_cents", "Credit"],
  ]) {
    money(["portfolio", "ledger", key], label + " · " + currency, "amount", true);
  }
  money(["portfolio", "cash", "annual_costs_cents"], "Annual operating costs · USD", "amount", true);
  money(["portfolio", "cash", "capital_cents"], "Capital cost · USD", "amount", true);
  rowsAt(inputs, ["portfolio", "suppliers"]).forEach((r, i) => {
    money(["portfolio", "suppliers", i, "parent"], r.id + " legal parent", "text", true);
    money(["portfolio", "suppliers", i, "capacity"], r.id + " available units");
  });
  moneyFields(inputs, money);
  return groups.filter((g) => g.fields.length);
}

function Edit({ control, inputs, name }: { control: Control; inputs: Inputs; name: string }) {
  const { label, kind, allowUnknown, path, options } = control;
  const value = readPath(inputs, path);
  const input = {
    name,
    required: !allowUnknown,
    defaultValue: kind === "amount" ? fromMinor(value) : String(value ?? ""),
  };
  return (
    <Field label={label}>
      {kind === "boolean" ? (
        <select {...input}>
          {allowUnknown && <option value="">Unknown</option>}
          <option value="true">Yes</option>
          <option value="false">No</option>
        </select>
      ) : kind === "choice" ? (
        <select {...input}>
          {allowUnknown && <option value="">Unknown</option>}
          {typeof value === "string" && !options?.includes(value) && <option value={value}>{value}</option>}
          {options?.map((o) => (
            <option key={o} value={o}>
              {titleCase(o)}
            </option>
          ))}
        </select>
      ) : kind === "text" ? (
        <input {...input} maxLength={160} />
      ) : (
        <input
          {...input}
          type="number"
          min={kind === "integer" ? undefined : 0}
          step={kind === "amount" ? "0.01" : "1"}
          placeholder={allowUnknown ? "Unknown" : undefined}
        />
      )}
    </Field>
  );
}

function IssueFields({ issue, reviewDay, mark }: { issue?: Exception; reviewDay: number; mark: () => void }) {
  const [owner, assign] = useState(issue?.owner ?? "");
  const [escalation, backup] = useState(issue?.escalation ?? "");
  const [handoff, pending] = useState(false);
  const [enabled, toggle] = useState(!!issue);
  const [state, change] = useState(issue?.state ?? "open");
  const closed = !!issue && issue.state !== "open";
  return (
    <details className="desk-fold">
      <summary>Exception owner and follow-up</summary>
      <label className="desk-check">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => toggle(e.target.checked)}
          name="exception"
          disabled={!!issue}
        />
        Track an exception
      </label>
      {enabled && issue && state === "open" && (
        <div className={reviewDay > issue.due_day ? "desk-warning" : "desk-note"}>
          <p>
            Review day {reviewDay} ·{" "}
            {reviewDay > issue.due_day
              ? reviewDay - issue.due_day + " days overdue"
              : "Due day " + issue.due_day}
            . This exercise sends no messages.
          </p>
          {handoff ? (
            <p>Check the new owner, backup, due day and action. Run the scenario, then save this handoff.</p>
          ) : (
            <button
              className="btn sm"
              type="button"
              disabled={!escalation.trim() || owner === escalation}
              onClick={() => {
                assign(escalation);
                backup("");
                pending(true);
                mark();
              }}
            >
              Assign to escalation contact
            </button>
          )}
        </div>
      )}
      {enabled && (
        <div className="desk-grid">
          <Field label="Exception category">
            <select name="category" defaultValue={issue?.category ?? "pending_evidence"}>
              {[
                "pending_evidence",
                "supplier_withdrawal",
                "duplicate_jobs",
                "reapproval",
                "delegated_absence",
                "failed_sync",
                "patch_rollback",
                "change_freeze",
                "disputed_outcome",
              ].map((value) => (
                <option key={value} value={value}>
                  {titleCase(value)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Owner">
            <input
              name="owner"
              value={owner}
              onChange={(e) => assign(e.target.value)}
              maxLength={160}
              required
            />
          </Field>
          <Field label="Escalation">
            <input
              name="escalation"
              value={escalation}
              onChange={(e) => backup(e.target.value)}
              maxLength={160}
              required
            />
          </Field>
          {(["id", "reason", "action", "evidence"] as const).map((key) => (
            <Field label={key === "id" ? "Exception ID" : titleCase(key)} key={key}>
              <input
                name={key}
                key={key === "evidence" && closed ? state : key}
                defaultValue={key === "evidence" && closed && state === "open" ? "" : (issue?.[key] ?? "")}
                disabled={key === "evidence" && closed && state === "open"}
                required={key !== "evidence" || state === "resolved"}
                maxLength={160}
                readOnly={!!issue && key === "id"}
              />
            </Field>
          ))}
          <Field label="Due day">
            <input type="number" name="due_day" min="0" required defaultValue={issue?.due_day} />
          </Field>
          <Field label="Exception status">
            <select name="state" value={state} onChange={(event) => change(event.target.value)}>
              {["open", "resolved", "rejected", "withdrawn", "superseded"].map((s) => (
                <option key={s} value={s}>
                  {titleCase(s)}
                </option>
              ))}
            </select>
          </Field>
          {closed && state !== "open" && (
            <div>
              <p>
                Reopen before changing a closed decision. Saving a new version preserves the original
                decision.
              </p>
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  change("open");
                  mark();
                }}
              >
                Reopen exception
              </button>
            </div>
          )}
        </div>
      )}
    </details>
  );
}

function PagedFields({
  group,
  index,
  inputs,
  show,
}: {
  group: Group;
  index: number;
  inputs: Inputs;
  show: Ref<(field: number) => void>;
}) {
  const count = group.fields.length;
  const per = group.pageSize ?? 24;
  const [page, go] = useState(0);
  const [visited, keep] = useState([0]);
  const pages = Math.ceil(count / per);
  const details = useRef<HTMLDetailsElement>(null);
  function visit(next: number) {
    if (!visited.includes(next)) keep([...visited, next]);
    go(next);
  }
  useImperativeHandle(show, () => (field: number) => {
    visit(Math.floor(field / per));
    if (details.current) details.current.open = true;
    requestAnimationFrame(() => {
      const target = details.current?.querySelector<HTMLElement>('[name="plan_' + index + "_" + field + '"]');
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "center" });
    });
  });
  return (
    <details className="desk-fold" ref={details} open={index === 0}>
      <summary>{group.label}</summary>
      {group.hint && <p>{group.hint}</p>}
      {pages > 1 && (
        <Field label={group.label + " · fields"}>
          <select value={page} onChange={(event) => visit(Number(event.target.value))}>
            {Array.from({ length: pages }, (_, number) => (
              <option key={number} value={number}>
                {number * per + 1}–{Math.min(count, number * per + per)} · {group.fields[number * per].label}
              </option>
            ))}
          </select>
        </Field>
      )}
      {visited.map((n) => (
        <div key={n} hidden={n !== page} onInvalidCapture={() => go(n)}>
          <div className="desk-grid">
            {group.fields.slice(per * n, per * (n + 1)).map((ctrl, i) => (
              <Edit key={i} name={"plan_" + index + "_" + (n * per + i)} inputs={inputs} control={ctrl} />
            ))}
          </div>
        </div>
      ))}
    </details>
  );
}

export function PlanFields({ plan, preview, mark, dirty, busy, savedVersion, fieldRef }: Props) {
  const editable = editableCalendar(plan.inputs);
  const groups = controls({ ...plan, inputs: editable });
  const [message, report] = useState("");
  const [raw, toggle] = useState(false);
  const pages = useRef<Array<((field: number) => void) | null>>([]);
  useImperativeHandle(fieldRef, () => (path: Path) => {
    if (raw && dirty) {
      report("Finish or reset your JSON changes before opening a field.");
      return;
    }
    const key = JSON.stringify(path);
    for (const [i, group] of groups.entries()) {
      const field = group.fields.findIndex((control) => JSON.stringify(control.path) === key);
      if (field < 0) continue;
      if (raw) toggle(false);
      requestAnimationFrame(() => pages.current[i]?.(field));
      return;
    }
    report("This value is only available in the full scenario inputs.");
  });
  const issue = readPath(plan.inputs, ["portfolio", "exception"]) as Exception | undefined;
  function readDraft(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    report("");
    try {
      if (raw) {
        const draft = JSON.parse(read(data, "advanced"));
        if (!draft || !draft[plan.sector] || !draft.portfolio)
          throw new Error("Include the selected exercise and portfolio.");
        preview(draft);
        return;
      }
      const edits: Change[] = [];
      groups.forEach((group, g) =>
        group.fields.forEach(({ path, kind }, i) => {
          const key = "plan_" + g + "_" + i;
          if (!data.has(key)) return;
          const value = read(data, key);
          const normalized = formValue(kind, value);
          if (normalized !== readPath(editable, path)) edits.push([path, normalized]);
        }),
      );
      const draft = applyEdits(editable, edits);
      applyWindow(draft, data);
      addStockMovement(draft, data);
      editOccurrence(draft, data);
      applyTrial(draft, data);
      if (data.has("exception") || issue) {
        (draft.portfolio as Inputs).exception = {
          id: read(data, "id"),
          owner: read(data, "owner"),
          category: read(data, "category"),
          state: read(data, "state"),
          reason: read(data, "reason"),
          action: read(data, "action"),
          due_day: Number(read(data, "due_day")),
          escalation: read(data, "escalation"),
          evidence:
            issue && issue.state !== "open" && read(data, "state") === "open"
              ? null
              : read(data, "evidence") || null,
          ...nextException(savedVersion),
        };
      }
      preview(draft);
    } catch (error) {
      report(
        error instanceof SyntaxError
          ? "Invalid input file. Check the JSON syntax."
          : error instanceof Error
            ? error.message
            : "Check the inputs.",
      );
    }
  }
  return (
    <form
      className="desk-form"
      onSubmit={readDraft}
      onChange={(event) => {
        const field = event.target;
        if (!(field instanceof HTMLSelectElement) || field.name) mark();
      }}
    >
      <fieldset className="plan-inputs" disabled={busy}>
        <div className="desk-spread">
          <h2>Assumptions</h2>
          <button
            type="button"
            className="btn sm"
            disabled={busy || dirty}
            onClick={() => {
              toggle((v) => !v);
              report("");
            }}
          >
            {raw ? "Use form" : "Edit all inputs"}
          </button>
        </div>
        {raw ? (
          <Field
            label="Full scenario inputs · JSON"
            hint="Use synthetic values only. Monetary fields ending in cents and the ledger baseline are in minor units."
          >
            <textarea
              className="plan-json"
              dir="ltr"
              name="advanced"
              rows={18}
              required
              spellCheck={false}
              defaultValue={JSON.stringify(plan.inputs, null, 2)}
            />
          </Field>
        ) : (
          <>
            <ShiftChange inputs={plan.inputs} />
            <StockChange plan={plan} />
            <OccurrenceChange plan={plan} />
            {groups.map((group, index) => (
              <PagedFields
                show={(fn) => {
                  pages.current[index] = fn;
                }}
                key={group.label}
                group={group}
                index={index}
                inputs={editable}
              />
            ))}
            <Trial inputs={plan.inputs} />
            <IssueFields
              mark={mark}
              issue={issue}
              reviewDay={Number(readPath(plan.inputs, ["portfolio", "review_day"]) ?? 0)}
            />
          </>
        )}
      </fieldset>
      {message && (
        <div className="desk-problem" role="alert">
          {message}
        </div>
      )}
      <div className="plan-submit">
        <Save busy={busy} label="Run scenario" />
      </div>
    </form>
  );
}
