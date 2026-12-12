import { Facts, displayValue } from "./facts";
import { moneyOutput, readPath, rowsAt, type Inputs, type Simulation } from "./simulation";

export function IndustrialScope({ plan }: { plan: Simulation }) {
  const r = plan.report.sector;
  if (!r.baseline_sha256) return null;
  const use = r.selected_use;
  const baseline = (key: string) => readPath(plan.inputs, ["spares", "baseline", key]);
  const proof = (key: string) => readPath(plan.inputs, ["spares", "evidence", key]);
  return (
    <section aria-label="Industrial decision scope">
      <h3>Which use does this cover?</h3>
      {use ? (
        <>
          <p>
            <b dir="auto">{use.part}</b> · Site {use.site} · {use.duty} · Noncritical trial
          </p>
          <Facts
            values={{
              equipment: use.equipment,
              program: use.program,
              occurrence: use.occurrence,
              variant: use.variant,
              drawing: use.revision,
              tolerance_in_micrometres: baseline("tolerance_um"),
            }}
          />
        </>
      ) : (
        <p className="desk-warning">
          No unique in-scope use. Check the duty, criticality, drawing and part identifiers. A filename or
          similar shape cannot establish a match.
        </p>
      )}
      {!!r.source_issues?.length && (
        <div className="desk-warning">
          <b>Price comparison withheld</b>
          {r.source_issues.map((issue) => (
            <p key={issue}>{issue}</p>
          ))}
        </div>
      )}
      <div className={r.lot_reviewed ? "desk-note" : "desk-warning"}>
        <b>{r.lot_reviewed ? "Fictional lot matches this baseline" : "Lot evidence on hold"}</b>
        {r.lot_issues?.map((issue) => <p key={issue}>{issue}</p>)}
        <p>A matching measurement alone cannot qualify the lot or authorize a release.</p>
      </div>
      <details className="desk-fold">
        <summary>Compare drawing and certificate</summary>
        <Facts
          values={{
            geometry: use?.geometry,
            bill_of_materials: baseline("bom"),
            instructions: baseline("instructions"),
            inspection_plan: baseline("inspection"),
            specification: baseline("specification"),
            required_lot: baseline("lot"),
            reported_lot: proof("lot"),
            certificate: proof("certificate"),
            site: proof("site"),
            issuer: proof("issuer"),
            lot_reviewer: proof("reviewer"),
            valid_through_day: proof("expires"),
          }}
        />
        <p>Current baseline · SHA-256</p>
        <code>{r.baseline_sha256}</code>
        <p>Certificate baseline · SHA-256</p>
        <code>{displayValue(proof("baseline_sha256"))}</code>
        <p>
          Changing the use, drawing, limits or manufacturing requirements invalidates the original
          certificate. Reload the fictional exercise to restore its original scope.
        </p>
      </details>
    </section>
  );
}

export function SupplyTerms({ plan, row, index }: { plan: Simulation; row: Inputs; index: number }) {
  const terms = rowsAt(plan.inputs, ["spares", "alternatives"])[index];
  if (!terms) return null;
  const price = (key: string) => moneyOutput(terms[key + "_cents"], String(terms.currency));
  return (
    <>
      <p>
        {displayValue(terms.quantity)} pieces · Through day {displayValue(terms.horizon_day)} ·{" "}
        {displayValue(terms.currency)}
      </p>
      {Array.isArray(row.missing_terms) && !!row.missing_terms.length && (
        <p className="desk-warning">
          Missing costs · {row.missing_terms.map((key) => (key === "unit" ? "unit price" : key)).join(", ")}
        </p>
      )}
      <details className="desk-fold">
        <summary>Cost breakdown</summary>
        <Facts
          values={{
            unit_price: price("unit"),
            valid_through_day: terms.valid_through,
            carrying: price("carrying"),
            qualification: price("qualification"),
            freight: price("freight"),
            disposal: price("disposal"),
            interruption: price("interruption"),
            estimated_difference: moneyOutput(row.estimated_delta_cents, String(terms.currency)),
          }}
        />
        <p>
          All charges except unit price cover the full lot. The limit rounds down to the nearest cent after
          charges. A modeled difference is an estimate only.
        </p>
      </details>
    </>
  );
}

export function TrialPrice({ plan }: { plan: Simulation }) {
  const r = plan.report.sector;
  if (!r.scope_eligible || r.source_issues?.length || !rowsAt(plan.inputs, ["spares", "alternatives"]).length)
    return null;
  const cost = readPath(plan.inputs, ["spares", "cost"]) as Inputs;
  const price = (value: unknown) => (value == null ? "unknown" : moneyOutput(value, String(cost.currency)));
  const additional = Object.entries(cost.other_cents ?? {});
  return (
    <section aria-label="Trial price assumptions" className="desk-note">
      <b>
        Trial estimate · {price(cost.baseline_cents)} budget for {displayValue(cost.quantity)} pieces
      </b>
      <p>
        Assumed price per piece · {price(cost.price_cents)}. Lot charges include {price(cost.freight_cents)}{" "}
        freight and {price(cost.qualification_cents)} qualification.
        {additional.map(([name, amount]) => (
          <span key={name}>
            {" "}
            {name} · {price(amount)}.
          </span>
        ))}
      </p>
      <p>
        Change this estimate under Capacity and cost. Each supply route below uses separate charges and a
        separate price.
      </p>
    </section>
  );
}
