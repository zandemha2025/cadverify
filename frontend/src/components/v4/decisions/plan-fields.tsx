"use client";

import { useState, type FormEvent } from "react";
import { Field, Save } from "./components";
import { titleCase } from "./domain";
import {
  applyEdits,
  fromMinor,
  minor,
  readPath,
  rowsAt,
  type Change,
  type Exception,
  type Inputs,
  type Path,
  type Simulation,
} from "./simulation";

type Props = {
  plan: Simulation;
  preview: (values: Inputs) => void;
  mark: () => void;
  dirty: boolean;
  busy: boolean;
};
type Kind = "count" | "integer" | "amount" | "text" | "choice";
type Control = { path: Path; label: string; kind: Kind; allowUnknown: boolean; options?: string[] };
type Group = { label: string; hint?: string; fields: Control[] };
const read = (data: FormData, k: string) => String(data.get(k) ?? "").trim();

function controls({ inputs, sector }: Simulation) {
  const groups: Group[] = [];
  function group(label: string, hint?: string) {
    const fields: Control[] = [];
    groups.push({ label, hint, fields });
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
    rowsAt(inputs, ["spares", "movements"]).forEach((r, i) => {
      main(["spares", "movements", i, "day"], titleCase(String(r.id)) + " day");
      main(["spares", "movements", i, "quantity"], titleCase(String(r.id)) + " change in pieces", "integer");
    });
    const capacity = group(
      "Capacity and cost",
      "Leave the price blank to compare the break-even point without a supplier quote.",
    );
    for (const key of Object.keys((readPath(inputs, ["spares", "free_minutes"]) as Inputs) ?? {}))
      capacity(["spares", "free_minutes", key], titleCase(key) + " free minutes");
    const currency = String(readPath(inputs, ["spares", "cost", "currency"]) ?? "USD");
    for (const [key, label] of [
      ["price_cents", "Assumed unit price"],
      ["baseline_cents", "Baseline for the lot"],
      ["freight_cents", "Freight"],
      ["qualification_cents", "Qualification"],
    ]) {
      capacity(["spares", "cost", key], label + " · " + currency, "amount", true);
    }
    const plant = group(
      "Facility eligibility",
      "Approval must cover this commodity, site and day. Changing a field here only changes the exercise.",
    );
    plant(["spares", "commodity"], "Required commodity", "text");
    plant(["spares", "review_day"], "Review day");
    rowsAt(inputs, ["spares", "plants"]).forEach((r, i) => {
      plant(["spares", "plants", i, "approved_for"], r.name + " approved commodity", "text", true);
      plant(["spares", "plants", i, "valid_through"], r.name + " valid through day");
      plant(["spares", "plants", i, "status"], r.name + " status", "choice", false, ["active", "suspended"]);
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
      "Compare each alternative separately. Each fee applies to this order once.",
    );
    options(["tooling", "tool", "counter"], "Recorded cycles");
    options(["tooling", "tool", "reserved"], "Reserved cycles");
    options(["tooling", "tool", "rated"], "Rated life in cycles");
    options(["tooling", "setup_min_per_size"], "Setup minutes per size");
    rowsAt(inputs, ["tooling", "options"]).forEach((r, i) => {
      const prefix = titleCase(String(r.action));
      options(["tooling", "options", i, "fee_cents"], prefix + " fee · USD", "amount", true);
      options(["tooling", "options", i, "stop_min"], prefix + " stopped minutes");
      options(["tooling", "options", i, "available_cycles"], prefix + " cycles available");
    });
    const evidence = group(
      "Facility, transfer and evidence",
      "Apply the trial to the specified facility, lot, edition and run date.",
    );
    evidence(["tooling", "facility", "run_day"], "Planned run day");
    evidence(["tooling", "facility", "expires"], "Facility approval ends on day");
    evidence(["tooling", "applicability", "lot"], "Lot under review", "text");
    evidence(["tooling", "transfer", "first_article"], "First article", "choice", true, ["pass", "fail"]);
    rowsAt(inputs, ["tooling", "evidence"]).forEach((r, i) => {
      const prefix = r.list + " · " + String(r.reference ?? i + 1);
      evidence(["tooling", "evidence", i, "result"], prefix + " result", "choice", true, ["pass", "fail"]);
      evidence(["tooling", "evidence", i, "expires"], prefix + " expiry day", "count", true);
    });
  }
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
      {kind === "choice" ? (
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

function IssueFields({ issue }: { issue?: Exception }) {
  const [enabled, toggle] = useState(!!issue);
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
      {enabled && (
        <div className="desk-grid">
          {(["id", "owner", "reason", "action", "escalation", "evidence"] as const).map((key) => (
            <Field label={key === "id" ? "Exception ID" : titleCase(key)} key={key}>
              <input
                name={key}
                defaultValue={issue?.[key] ?? ""}
                required={key !== "evidence"}
                maxLength={160}
                readOnly={!!issue && key === "id"}
              />
            </Field>
          ))}
          <Field label="Due day">
            <input type="number" name="due_day" min="0" required defaultValue={issue?.due_day} />
          </Field>
          <Field label="Exception status">
            <select name="state" defaultValue={issue?.state}>
              {["open", "resolved", "rejected", "withdrawn", "superseded"].map((s) => (
                <option key={s} value={s}>
                  {titleCase(s)}
                </option>
              ))}
            </select>
          </Field>
        </div>
      )}
    </details>
  );
}

export function PlanFields({ plan, preview, mark, dirty, busy }: Props) {
  const groups = controls(plan);
  const [message, report] = useState("");
  const [raw, toggle] = useState(false);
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
          const value = read(data, "plan_" + g + "_" + i);
          const normalized =
            value === ""
              ? null
              : kind === "amount"
                ? minor(value)
                : kind === "text" || kind === "choice"
                  ? value
                  : Number(value);
          if (normalized !== readPath(plan.inputs, path)) edits.push([path, normalized]);
        }),
      );
      const draft = applyEdits(plan.inputs, edits);
      if (data.has("exception") || issue) {
        const version = (issue?.version ?? 0) + 1;
        (draft.portfolio as Inputs).exception = {
          id: read(data, "id"),
          owner: read(data, "owner"),
          state: read(data, "state"),
          reason: read(data, "reason"),
          action: read(data, "action"),
          due_day: Number(read(data, "due_day")),
          escalation: read(data, "escalation"),
          evidence: read(data, "evidence") || null,
          version,
          apply_to: version,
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
    <form className="desk-form" onSubmit={readDraft} onChange={mark}>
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
          {groups.map(({ fields, hint, label }, g) => (
            <details className="desk-fold" open={g === 0} key={label}>
              <summary>{label}</summary>
              {hint && <p>{hint}</p>}
              <div className="desk-grid">
                {fields.map((ctrl, i) => (
                  <Edit key={i} name={"plan_" + g + "_" + i} inputs={plan.inputs} control={ctrl} />
                ))}
              </div>
            </details>
          ))}
          <IssueFields issue={issue} />
        </>
      )}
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
