import { useState } from "react";
import { Field } from "./components";
import { titleCase } from "./domain";
import { readPath, rowsAt, type Simulation } from "./simulation";

export function StockChange({ plan }: { plan: Simulation }) {
  const [kind, choose] = useState("");
  if (plan.sector !== "spares") return null;
  const movements = rowsAt(plan.inputs, ["spares", "movements"]);
  const holds = Object.entries(plan.report.sector.open_reservations ?? {});
  const targets = new Set(movements.filter((row) => !row.reverses).map((row) => String(row.id)));
  return (
    <details className="desk-fold">
      <summary>Record a stock movement</summary>
      <p>
        Enter a positive piece count. The movement type sets the sign. Unconfirmed movements stay out
        of the balance. To draw from a reservation, select it on the issue. Leave unknown dates blank.
      </p>
      <div className="desk-grid">
        <Field label="Movement type">
          <select name="stock_kind" value={kind} onChange={(e) => choose(e.target.value)}>
            <option value="">No new movement</option>
            {["reservation", "issue", "receipt", "return", "backorder", "obsolete", "reversal"].map((key) => (
              <option key={key} value={key}>
                {titleCase(key)}
              </option>
            ))}
          </select>
        </Field>
        {kind && (
          <>
            <Field label="Movement ID">
              <input name="stock_ref" required maxLength={160} />
            </Field>
            <Field label="Movement day">
              <input name="stock_day" type="number" min="0" required />
            </Field>
            <Field label="Movement confirmed">
              <select name="stock_confirmed" required defaultValue="">
                <option value="">Choose</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </select>
            </Field>
            {kind === "reversal" ? (
              <Field label="Reverse movement">
                <select name="stock_reverse" required defaultValue="">
                  <option value="">Choose a movement</option>
                  {[...targets].map((id) => (
                    <option key={id}>{id}</option>
                  ))}
                </select>
              </Field>
            ) : (
              <Field label="Movement pieces">
                <input name="stock_units" type="number" min="1" required />
              </Field>
            )}
            {kind === "issue" && (
              <Field label="Use reservation">
                <select name="stock_hold" defaultValue="">
                  <option value="">Take from free stock</option>
                  {holds.map(([id, q]) => (
                    <option value={id} key={id}>
                      {id} · {q} left
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {kind === "receipt" && (
              <>
                <Field label="Order day">
                  <input name="stock_ordered" type="number" min="0" placeholder="Unknown" />
                </Field>
                <Field label="Promised day">
                  <input name="stock_promised" type="number" min="0" placeholder="Unknown" />
                </Field>
              </>
            )}
          </>
        )}
      </div>
    </details>
  );
}

export function OccurrenceChange({ plan }: { plan: Simulation }) {
  const [mode, choose] = useState("");
  const board = plan.inputs.portfolio;
  if (!readPath(board, ["family_anchor"])) return null;
  const links = rowsAt(board, ["occurrences"]);
  const components = new Set([
    ...rowsAt(board, ["parts"]).map((r) => String(r.id)),
    ...links.map((r) => String(r.parent)),
  ]);
  return (
    <details className="desk-fold">
      <summary>Change an assembly link</summary>
      <p>Trace a component up to the assemblies that contain it. A link changes this simulation only.</p>
      <div className="desk-grid">
        <Field label="Assembly change">
          <select name="part_action" value={mode} onChange={(e) => choose(e.target.value)}>
            <option value="">Keep all links</option>
            <option value="add">Add a link</option>
            <option value="remove">Remove a link</option>
          </select>
        </Field>
        {mode === "add" && (
          <>
            <Field label="Occurrence ID">
              <input name="part_ref" required maxLength={160} />
            </Field>
            <Field label="Component">
              <select name="part_child" required defaultValue="">
                <option value="">Choose a component</option>
                {[...components].map((id) => (
                  <option key={id}>{id}</option>
                ))}
              </select>
            </Field>
            <Field label="Parent assembly">
              <input name="part_parent" required maxLength={160} />
            </Field>
          </>
        )}
        {mode === "remove" && (
          <Field label="Link to remove">
            <select name="part_ref" required defaultValue="">
              <option value="">Choose a link</option>
              {links.map((r, i) => (
                <option key={i} value={String(r.id)}>
                  {String(r.id)} · {String(r.child)} → {String(r.parent)}
                </option>
              ))}
            </select>
          </Field>
        )}
      </div>
    </details>
  );
}
