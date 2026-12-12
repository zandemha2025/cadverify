import { displayValue } from "./facts";
import { readPath, rowsAt, shiftCalendar, type Inputs, type CalendarResult } from "./simulation";

export function Capacity({
  portfolio,
  start,
  result,
}: {
  portfolio: Inputs;
  start: number;
  result: CalendarResult;
}) {
  const end = start + 10080;
  const outage = readPath(portfolio, ["trial", "outage"]) as Inputs | undefined;
  const comparison = result.comparison;
  const within = (a: number, b: number) => a < end && b > start;
  const interval = (a: number, b: number) =>
    shiftCalendar(Math.max(a, start)) + " – " + shiftCalendar(Math.min(b, end));
  const commitments = rowsAt(portfolio, ["commitments"]);
  const all = Object.entries(portfolio.calendars as Record<string, number[][]>);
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
      {result.conflict_keys?.map((s, i) => (
        <p className="desk-warning" key={i}>
          Check conflicting reservation or job · {s}
        </p>
      ))}
      <ul className="desk-list">
        {all.map(([resource, windows]) => {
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
                <p key={i}>Reserved · {interval(Number(c.start), Number(c.end))}</p>
              ))}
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
