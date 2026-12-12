import { useState } from "react";
import { Field } from "./components";
import { readPath, rowsAt, shiftCalendar, type Inputs } from "./simulation";

export function ShiftChange({ inputs }: { inputs: Inputs }) {
  const calendars = readPath(inputs, ["portfolio", "calendars"]) as Record<string, number[][]>;
  const names = Object.keys(calendars);
  const [resource, choose] = useState(names[0]);
  const [mode, select] = useState("");
  if (!names.length) return null;
  const shifts = calendars[resource];
  const reserved = rowsAt(inputs, ["portfolio", "commitments"])
    .map((row, i) => ({ resource: row.resource, start: row.start, end: row.end, index: i }))
    .filter(({ resource: name }) => name === resource);
  const remove = mode === "release" || mode === "close";
  const options =
    mode === "release"
      ? reserved.map((row) => ({ index: row.index, start: Number(row.start), end: Number(row.end) }))
      : shifts.map(([start, end], index) => ({ index, start, end }));
  return (
    <details className="desk-fold">
      <summary>Add or remove a shift or reservation</summary>
      <p>
        Shifts set working time. Reservations take that time away before any jobs are assigned. One change
        applies per run. No factory booking is made.
      </p>
      <div className="desk-grid">
        <Field label="Calendar change">
          <select name="window_mode" value={mode} onChange={(e) => select(e.target.value)}>
            <option value="">Keep current calendar</option>
            <option value="reserve">Add a reservation</option>
            <option value="shift">Add a staffed shift</option>
            <option value="release">Remove a reservation</option>
            <option value="close">Remove a staffed shift</option>
          </select>
        </Field>
        {mode && (
          <Field label="Calendar resource">
            <select name="window_resource" value={resource} onChange={(e) => choose(e.target.value)}>
              {names.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </Field>
        )}
        {mode &&
          (remove ? (
            <Field label="Interval to remove">
              <select key={mode + "-" + resource} name="window_index" defaultValue="" required>
                <option value="">{options.length ? "Select one interval" : "No matching intervals"}</option>
                {options.map(({ index, start, end }) => (
                  <option key={index} value={index}>
                    {index + 1} · {shiftCalendar(start)} – {shiftCalendar(end)}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <>
              <Field label="From minute">
                <input name="window_start" type="number" min="0" max="99999999" required />
              </Field>
              <Field label="Until minute">
                <input name="window_end" type="number" min="1" max="100000000" required />
              </Field>
            </>
          ))}
      </div>
      {mode && (
        <p>
          Day 1 starts at minute 0. Day 2 starts at 1440. An interval ending at minute 30 leaves minute 30
          free. Use Shared schedule to edit an existing interval.
        </p>
      )}
    </details>
  );
}
