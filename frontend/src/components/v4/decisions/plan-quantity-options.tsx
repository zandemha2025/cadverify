"use client";

import { Field } from "./components";
import {
  activeShift,
  dayLabels,
  projectionSummary,
  shiftLabels,
  type Calculation,
  type DayDraft,
  type Issue,
  type QuantityOptions,
  type QuantityResult,
  type ShiftDraft,
} from "./plan-quantities";

function focusField(form: HTMLFormElement | null, name: string) {
  requestAnimationFrame(() => {
    const target = form?.elements.namedItem(name);
    if (target instanceof HTMLElement) target.focus();
  });
}

export function QuantityOptionsEditor({
  kind, options, change, busy, issue,
}: {
  kind: Calculation;
  options: QuantityOptions;
  change: (next: QuantityOptions) => void;
  busy: boolean;
  issue: Issue | null;
}) {
  function field(label: string, name: string, value: string, edit: (next: string) => void, optional = false) {
    return (
      <Field key={name} label={label}>
        <input
          name={name}
          value={value}
          disabled={busy}
          inputMode="numeric"
          required={!optional}
          aria-invalid={issue?.field === name}
          aria-describedby={issue?.field === name ? "quantity-error" : undefined}
          onChange={(event) => edit(event.target.value)}
        />
      </Field>
    );
  }

  if (kind === "pairs") {
    const shift = activeShift(options);
    return (
      <>
        <div className="desk-actions">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={(event) => {
              change({
                ...options,
                manual: !!shift,
                shift: options.shift ?? { minutes: "", setup_minutes: "", minutes_per_start: "" },
              });
              focusField(event.currentTarget.form, shift ? "capacity" : "minutes");
            }}
          >
            {shift ? "Use available starts" : "Use shift time"}
          </button>
          <small>{shift
            ? "Setup uses part of the shift. Only whole starts fit in the remaining time."
            : "If you know the shift length and setup time, calculate capacity in minutes."}</small>
        </div>
        {shift && (
          <div className="desk-grid">
            {(Object.keys(shiftLabels) as (keyof ShiftDraft)[]).map((key) =>
              field(shiftLabels[key], key, shift[key], (value) => change({ ...options, shift: { ...shift, [key]: value } })),
            )}
          </div>
        )}
      </>
    );
  }

  const days = options.schedule ?? [];
  return (
    <>
      {!!days.length && (
        <p>
          Day 0 includes today’s demand. Enter later days in increasing order. Add confirmed receipts before
          subtracting each day’s new demand. Unconfirmed receipts do not count.
        </p>
      )}
      {days.map((row, i) => (
        <fieldset className="plan-inputs" key={i}>
          <legend>Future day {i + 1}</legend>
          <div className="desk-grid">
            {(Object.keys(dayLabels) as (keyof DayDraft)[]).map((key) =>
              field("Day " + (i + 1) + " " + dayLabels[key], "day_" + i + "_" + key, row[key], (value) =>
                change({ ...options, schedule: days.map((day, j) => i === j ? { ...row, [key]: value } : day) }),
              key === "unconfirmed_receipts"),
            )}
          </div>
          <div className="desk-actions">
            <button
              type="button"
              className="btn sm"
              disabled={busy}
              onClick={(event) => {
                change({ ...options, schedule: days.filter((_, j) => j !== i) });
                focusField(event.currentTarget.form, i < days.length - 1 ? "day_" + i + "_day" : "add_day");
              }}
            >
              Remove day {i + 1}
            </button>
          </div>
        </fieldset>
      ))}
      <div className="desk-actions">
        <button
          type="button"
          name="add_day"
          className="btn"
          disabled={busy || days.length >= 365}
          onClick={(event) => {
            const day = { day: "", confirmed_receipts: "", additional_demand: "", unconfirmed_receipts: "" };
            change({ ...options, schedule: [...days, day] });
            focusField(event.currentTarget.form, "day_" + days.length + "_day");
          }}
        >
          Add a day
        </button>
        <small>{days.length
          ? "Up to 365 entries, from day 1 to day 3,650."
          : "Include future receipts and demand to find the first shortage."}</small>
      </div>
    </>
  );
}

export function QuantityProjection({ answer }: { answer: QuantityResult }) {
  const summary = projectionSummary(answer);
  if (!summary) return null;
  const title = answer.kind === "stock" ? "Stock by day" : "Shift capacity";
  return (
    <section aria-label={title}>
      <h3>{title}</h3>
      <p><strong>{summary}</strong></p>
      {answer.kind === "stock" && (
        <ul className="desk-list">
          {answer.result.timeline?.map(({ day, balance, gap }) => (
            <li key={day} className="desk-spread">
              <b>Day {day}</b>
              <span>Balance {balance.toLocaleString("en-US")}</span>
              <span>{gap ? gap.toLocaleString("en-US") + " short" : "No shortage"}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
