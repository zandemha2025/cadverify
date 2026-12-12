import { useState } from "react";
import { Field } from "./components";
import { displayValue } from "./facts";
import {
  readPath,
  rowsAt,
  shiftCalendar,
  type EditField,
  type Inputs,
  type CalendarResult,
} from "./simulation";

export function Capacity({
  portfolio,
  start,
  result,
  edit,
}: {
  edit?: EditField;
  portfolio: Inputs;
  start: number;
  result: CalendarResult;
}) {
  const [query, search] = useState("");
  const end = start + 10080;
  const outage = readPath(portfolio, ["trial", "outage"]) as Inputs | undefined;
  const comparison = result.comparison;
  const within = (a: number, b: number) => a < end && b > start;
  const interval = (a: number, b: number) =>
    shiftCalendar(Math.max(a, start)) + " – " + shiftCalendar(Math.min(b, end));
  const commitments = rowsAt(portfolio, ["commitments"]);
  const all = Object.entries(portfolio.calendars as Record<string, number[][]>);
  const matches = all.filter(([name]) => name.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <>
      {comparison && (
        <>
          <h3>Route comparison · {comparison.job_id}</h3>
          <p>
            Each route starts with the same jobs, reservations and outage. A listed qualification applies only
            to this exercise.
          </p>
          <ul className="desk-list">
            {comparison.routes.map((row, i) => (
              <li key={i}>
                <b>
                  {row.id ?? "Original resources"}
                  {row.id === comparison.selected ? " · Selected" : ""}
                </b>
                <p>
                  {row.available == null
                    ? "Cannot place job · " + row.reason
                    : "Available " + shiftCalendar(row.available)}{" "}
                  · {row.count} jobs fit
                </p>
                {row.conflicts > 0 && <p>{row.conflicts} conflicts need review.</p>}
                {!!row.displaced.length && <p>Displaced · {row.displaced.join(", ")}</p>}
              </li>
            ))}
          </ul>
          <h3>Change from original schedule</h3>
          {!comparison.changed.length ? (
            <p>No delivery times changed.</p>
          ) : (
            <ul className="desk-list">
              {comparison.changed.map((row) => (
                <li key={row.id}>
                  <b>{row.id}</b> · {row.was == null ? "Unscheduled" : shiftCalendar(row.was)} →{" "}
                  {row.now == null ? "No slot" : shiftCalendar(row.now)}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <h3>Resources · week {start / 10080 + 1}</h3>
      <p>
        Shifts are the available working windows before subtracting reservations and maintenance. Each job
        needs all of its listed resources at once.
      </p>
      {result.reservation_conflicts?.map((issue) => (
        <div className="desk-warning" key={issue.reservation}>
          <b>
            Reservation {issue.reservation} · {issue.resource} · minutes {issue.start}–{issue.end}
          </b>
          <p>
            {issue.reason} · minutes {issue.blocked_start}–{issue.blocked_end}
          </p>
          {issue.alternative_start == null ? (
            <p>No later slot fits. Check the staffed shifts, length or other bookings.</p>
          ) : (
            <p>
              Next opening · minutes {issue.alternative_start}–
              {issue.alternative_start + issue.end - issue.start}. Run the change to see which jobs move.
              Other conflicts may need this same slot.
            </p>
          )}
          {edit && (
            <button
              type="button"
              className="btn sm"
              onClick={() => edit(["portfolio", "commitments", issue.reservation - 1, "start"])}
            >
              Edit reservation {issue.reservation}
            </button>
          )}
        </div>
      ))}
      {result.conflict_keys?.slice(result.reservation_conflicts?.length ?? 0).map((s, i) => (
        <p className="desk-warning" key={i}>
          Check conflicting reservation or job · {s}
        </p>
      ))}
      {all.length > 5 && (
        <>
          <Field label="Find resource">
            <input type="search" value={query} onChange={(e) => search(e.target.value)} />
          </Field>
          <p aria-live="polite">
            {matches.length} of {all.length} resources · all conflicts stay visible
          </p>
          {!matches.length && (
            <button type="button" className="btn sm" onClick={() => search("")}>
              Show all resources
            </button>
          )}
        </>
      )}
      <ul className="desk-list">
        {matches.map(([resource, windows]) => {
          const shifts = windows.filter(([a, b]) => within(a, b));
          const held = commitments.filter(
            (c) => c.resource === resource && within(Number(c.start), Number(c.end)),
          );
          const down = outage?.resource === resource && within(Number(outage.start), Number(outage.end));
          const skills = readPath(portfolio, ["skills", resource]);
          return (
            <li key={resource}>
              <b>{resource}</b>
              {!!skills && <span> · {displayValue(skills)}</span>}
              <p>
                {shifts.length
                  ? "Shift · " + shifts.map(([a, b]) => interval(a, b)).join(" · ")
                  : "No working window this week"}
              </p>
              {held.map((c, i) => (
                <p key={i}>
                  Reserved · {interval(Number(c.start), Number(c.end))} · Reservation{" "}
                  {commitments.indexOf(c) + 1}
                </p>
              ))}
              {edit && (
                <div className="desk-actions">
                  {!!shifts.length && (
                    <button
                      className="btn sm"
                      type="button"
                      onClick={() =>
                        edit(["portfolio", "calendars", resource, windows.indexOf(shifts[0]), 0])
                      }
                    >
                      Edit first shift
                    </button>
                  )}
                  {held.map((c, i) => (
                    <button
                      className="btn sm"
                      type="button"
                      key={i}
                      onClick={() => edit(["portfolio", "commitments", commitments.indexOf(c), "start"])}
                    >
                      Open reservation {commitments.indexOf(c) + 1}
                    </button>
                  ))}
                </div>
              )}
              {down && (
                <p className="desk-warning">Offline · {interval(Number(outage.start), Number(outage.end))}</p>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
