import { useState } from "react";
import { Field } from "./components";
import { titleCase } from "./domain";
import { moneyOutput, readPath, rowsAt, type EditField, type Inputs, type Simulation } from "./simulation";

type Props = { plan: Simulation; edit?: EditField };

function Concentration({ plan }: { plan: Simulation }) {
  const [dimension, pick] = useState("parent");
  const [basis, choose] = useState("spend");
  const risk = plan.report.portfolio;
  const exposure = risk.exposure ?? {};
  const group = exposure[dimension]?.[basis];
  const total = group?.denominator;
  const amount = (value: number) =>
    basis === "spend" ? moneyOutput(value, risk.finance?.currency ?? "") : value + " units";

  return (
    <>
      <div className="desk-grid">
        <Field label="Group by">
          <select value={dimension} onChange={(e) => pick(e.target.value)}>
            {Object.keys(exposure).map((k) => (
              <option key={k} value={k}>
                {k === "parent" ? "Legal parent" : titleCase(k)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Measure">
          <select value={basis} onChange={(e) => choose(e.target.value)}>
            {["spend", "demand", "capacity"].map((k) => (
              <option key={k} value={k}>
                {k === "capacity" ? "Eligible capacity" : titleCase(k)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {group && total != null ? (
        <>
          <p>
            <b>
              Known {basis} · {amount(total)}
            </b>{" "}
            · {group.unknown_rows} {group.unknown_rows === 1 ? "row" : "rows"} with gaps
          </p>
          {!!group.unattributed && (
            <p className="desk-warning">
              {amount(group.unattributed)} has no {titleCase(dimension).toLowerCase()} assignment. It stays in
              the total.
            </p>
          )}
          {!!group.unknown_amounts && (
            <p className="desk-warning">
              Missing values · {group.unknown_amounts}. Shares cover reported amounts only.
            </p>
          )}
          <ul className="desk-list">
            {Object.entries(group.shares).map(([name, share]) => (
              <li key={name} className="desk-spread">
                <b dir="auto">{name}</b>
                <span>
                  {amount(Math.round(total * share))} of {amount(total)} · {(100 * share).toFixed(2)}%
                </span>
              </li>
            ))}
          </ul>
          {group.hhi != null && group.top != null ? (
            <p>
              Largest share · {(100 * group.top).toFixed(2)}% · Concentration {group.hhi}
            </p>
          ) : (
            <p>Largest share and concentration unavailable. Check the totals and missing assignments.</p>
          )}
          <small>
            Concentration is the sum of squared shares. One means a single group accounts for the total.
            Capacity uses independent, in-scope alternatives. Spend and demand include disrupted sites.
          </small>
        </>
      ) : (
        <p className="desk-warning">No comparable total. Check currency and duplicate source records.</p>
      )}
    </>
  );
}

function Coverage({ plan, edit }: Props) {
  const risk = plan.report.portfolio;
  const rows = rowsAt(plan.inputs, ["portfolio", "suppliers"]);
  const firstRow = new Map<unknown, number>();
  const demand = new Map<string, number>();
  const day = Number(readPath(plan.inputs, ["portfolio", "review_day"]) ?? 0);
  const outage = readPath(plan.inputs, ["portfolio", "outage_site"]);
  for (const [index, row] of rows.entries()) {
    if (firstRow.has(row.id)) continue;
    firstRow.set(row.id, index);
    const step = String(row.operation);
    demand.set(step, (demand.get(step) ?? 0) + Number(row.demand ?? 0));
  }
  return (
    <>
      <h3>Disruption and recovery</h3>
      <p>
        Review day {day} · {outage ? "Site " + outage + " unavailable" : "No site outage"}
      </p>
      {edit && outage !== undefined && (
        <button type="button" className="btn sm" onClick={() => edit(["portfolio", "outage_site"])}>
          Edit site outage
        </button>
      )}
      {risk.supplier_conflicts?.length ? (
        <p className="desk-warning">
          Conflicting suppliers · {risk.supplier_conflicts.join(", ")}. Resolve before comparing coverage.
        </p>
      ) : (
        <>
          {Object.entries(risk.uncovered ?? {}).map(([op, n]) => (
            <p key={op} className={n ? "desk-warning" : "desk-note"}>
              {op} · {n} of {demand.get(op) ?? 0} known units uncovered
            </p>
          ))}
          {!!risk.unknown_demand && (
            <p className="desk-warning">Unknown demand · {risk.unknown_demand} rows outside the count</p>
          )}
          <p>
            {risk.recovery_days == null
              ? "Full recovery date unknown"
              : "Recovery in " + risk.recovery_days + " days · day " + (day + risk.recovery_days)}
          </p>
        </>
      )}
      <p>
        Capacity is assigned in recovery order. Shared machines and subcontractors count once. A site total
        without a machine ID cannot add capacity to identified machines there. Each site’s qualification must
        last until it can supply.
      </p>
      <ul className="desk-list">
        {rows.map((row, i) => {
          const id = String(row.id);
          if (firstRow.get(row.id) !== i && !risk.supplier_conflicts?.includes(id)) {
            return <li key={i}>{id} · Duplicate source row counted once</li>;
          }
          const reason = readPath(risk, ["supplier_holds", id]);
          const ready = typeof row.recovery_days === "number" ? day + row.recovery_days : null;
          return (
            <li key={i}>
              <b dir="auto">
                {id} · {String(row.site)} · {String(row.operation)}
              </b>
              <p>
                Capacity {String(row.capacity ?? "unknown")} · Assigned{" "}
                {String(readPath(risk, ["allocation", id]) ?? 0)} · Demand {String(row.demand ?? "unknown")}
              </p>
              <p>
                Earliest recovery day {ready ?? "unknown"} · Valid through day{" "}
                {String(row.expires ?? "unknown")}
              </p>
              <small>
                Parent {String(row.parent ?? "unknown")} · Resource {String(row.resource ?? "unknown")} ·
                Subcontractor {String(row.subcontractor ?? "unknown")}
              </small>
              {typeof reason === "string" && <p className="desk-warning">Excluded · {reason}</p>}
              {!risk.supplier_conflicts?.length && risk.eligible_suppliers?.includes(id) && (
                <p>Included in the modeled capacity total.</p>
              )}
              {edit && row.expires !== undefined && (
                <div className="desk-actions">
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => edit(["portfolio", "suppliers", i, "expires"])}
                  >
                    Edit dates · {id}
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function FamilyImpact({ plan }: Props) {
  const r = plan.report.portfolio;
  const members = r.family_members ?? [];
  const groups = rowsAt(r, ["discovered_families"]);
  const parts = rowsAt(plan.inputs, ["portfolio", "parts"]).filter((row) => members.includes(String(row.id)));
  const links = rowsAt(plan.inputs, ["portfolio", "occurrences"]).filter((row) =>
    r.affected_occurrences?.includes(String(row.id)),
  );
  const costs = readPath(plan.inputs, ["portfolio", "family_cost"]) as Inputs | undefined;
  const fields = new Set([...(r.differences ?? []), ...(r.missing_fields ?? [])]);
  const money = (value: unknown) => moneyOutput(value, r.finance?.cash_currency ?? "");
  return (
    <>
      <h3 id="plan-family" tabIndex={-1}>
        Standard part candidates
      </h3>
      <p>{members.join(", ") || "No candidate parts"}</p>
      {!!groups.length && (
        <details className="desk-fold">
          <summary>Geometry and dimension groups</summary>
          <ul className="desk-list">
            {groups.map((group, i) => (
              <li key={i}>
                {String(group.geometry)} · {String(group.dimensions)} ·{" "}
                {Array.isArray(group.members) ? group.members.join(", ") : "—"}
              </li>
            ))}
          </ul>
        </details>
      )}
      {!!r.unmatched_members?.length && (
        <p>Outside the selected geometry and dimensions · {r.unmatched_members.join(", ")}</p>
      )}
      {r.bom_conflicts?.length ? (
        <p className="desk-warning">
          Conflicting IDs or assembly cycle · {r.bom_conflicts.join(", ")}. Resolve the links before comparing
          costs.
        </p>
      ) : null}
      {r.reviewable_family ? (
        <p className="desk-note">
          Entered requirements match for review. Only the design owner can release a substitution.
        </p>
      ) : (
        <p className="desk-warning">
          Substitution comparison on hold. Check both parts, requirements and assembly links.
        </p>
      )}
      <ul className="desk-list">
        {[...fields].map((field) => (
          <li key={field}>
            <b>{titleCase(field)}</b>
            <p>
              {parts.map((part) => String(part.id) + " · " + String(part[field] ?? "unknown")).join(" / ")}
            </p>
          </li>
        ))}
      </ul>
      <h4>Assembly impact</h4>
      {links.length ? (
        <ul className="desk-list">
          {links.map((link, i) => (
            <li key={i}>
              {String(link.id)} · {String(link.child)} → {String(link.parent)}
            </li>
          ))}
        </ul>
      ) : (
        <p>No linked assembly records.</p>
      )}
      {!!costs && (
        <>
          <h4>Cost of changing this family</h4>
          <ul className="desk-list">
            {["gross", "qualification", "inventory", "scrap", "commitments", "retooling"].map((key) => (
              <li key={key} className="desk-spread">
                <span>{key === "inventory" ? "Stranded inventory" : titleCase(key)}</span>
                <b>{money(costs[key])}</b>
              </li>
            ))}
          </ul>
          <p className={r.net_cents == null || r.net_cents < 0 ? "desk-warning" : "desk-note"}>
            Modeled net · {money(r.net_cents)}
          </p>
          <p>
            Subtract all five costs from the gross amount. A negative net adds cost. No substitution or saving
            is approved.
          </p>
        </>
      )}
    </>
  );
}

export function Disruption({ plan, edit }: Props) {
  return (
    <>
      <h3 id="plan-dependencies" tabIndex={-1}>
        Common suppliers and dependencies
      </h3>
      <Concentration plan={plan} />
      <Coverage plan={plan} edit={edit} />
      <FamilyImpact plan={plan} />
    </>
  );
}
