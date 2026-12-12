import {
  applyEdits,
  moneyOutput,
  readPath,
  rowsAt,
  type Change,
  type Inputs,
  type Simulation,
} from "./simulation";

type Trial = { label: string; changes: Change[] };

function spareExample(plan: Simulation) {
  const result = plan.report.sector;
  const capacity = result.capacity;
  const conflict = capacity?.window_conflict;
  const shortage = result.first_shortage;
  const trials: Trial[] = [];
  const moves = rowsAt(plan.inputs, ["spares", "movements"]);
  const receipt = moves.findIndex((row) => row.id === "receipt" && Number(row.quantity) > 0);
  const issue = moves.find((row) => row.id === "issue" && Number(row.quantity) < 0);
  if (receipt >= 0 && typeof issue?.day === "number" && issue.day > 0) {
    const day = issue.day - 1;
    trials.push({
      label: "Move the receipt to day " + day,
      changes: [[["spares", "movements", receipt, "day"], day]],
    });
  }
  if (
    capacity?.required_minutes &&
    capacity.combined_window_min &&
    capacity.combined_window_min <= 100000000
  ) {
    const limit = capacity.combined_window_min;
    const totals = Object.entries(capacity.required_minutes);
    trials.push({
      label: "Match total minutes",
      changes: totals.map(([key, minutes]) => [["spares", "free_minutes", key], minutes]),
    });
    trials.push({
      label: "Keep stations open through minute " + limit,
      changes: totals.map(([key]) => [["spares", "free_minutes", key], limit]),
    });
  }
  const price = ["spares", "cost", "price_cents"];
  const currency = readPath(plan.inputs, ["spares", "cost", "currency"]);
  if (currency === "USD" && result.break_even_each_cents != null) {
    trials.push({ label: "Try $7.25 per piece", changes: [[price, 725]] });
    trials.push({ label: "Clear the assumed price", changes: [[price, null]] });
  }
  const heading =
    readPath(result, ["reconciled"]) === false
      ? "The inventory records need reconciliation."
      : shortage
        ? shortage.units === 1
          ? "A one-piece shortage starts on day " + shortage.day + "."
          : "Stock falls short by " + shortage.units + " pieces on day " + shortage.day + "."
        : "The confirmed movements cover demand in this exercise.";
  const note = conflict
    ? "The totals fit, but the " +
      conflict.resource +
      " window closes too early for job " +
      conflict.job +
      "."
    : capacity?.unbooked.length
      ? "The jobs need overlapping machine, operator and inspection time. Matching the totals alone may leave a job waiting."
      : capacity?.assignments.length
        ? "The jobs fit these windows. Check the remaining site and inspection holds before drawing conclusions."
        : "Capacity is unconfirmed.";
  const money =
    typeof currency === "string" && result.break_even_each_cents != null
      ? "The price limit is " +
        moneyOutput(result.break_even_each_cents, currency) +
        " per piece after extra costs. " +
        (result.simulated_delta_cents == null
          ? "You can test a price without entering a real quote."
          : result.simulated_delta_cents === 0
            ? "This price exactly matches the baseline."
            : moneyOutput(Math.abs(result.simulated_delta_cents), currency) +
              (result.simulated_delta_cents < 0
                ? " above the baseline for this lot."
                : " below the baseline for this lot."))
      : "A price limit needs a comparable baseline, charges and quantity.";
  return { heading, note, money, trials };
}

function toolingExample(plan: Simulation) {
  const result = plan.report.sector;
  const options = rowsAt(plan.inputs, ["tooling", "options"]);
  const index = options.findIndex((row) => row.action === "refurbish");
  const repair = result.options?.find((row) => row.action === "refurbish");
  const trials: Trial[] = [];
  const shift = repair?.shift_needed_min;
  if (shift && shift <= 100000000 && !repair?.calendar)
    trials.push({ label: "Test a " + shift + "-minute shift", changes: [[["tooling", "shift_min"], shift]] });
  const fee = ["tooling", "options", index, "fee_cents"];
  if (index >= 0 && repair?.fee_ceiling_cents != null)
    trials.push({
      label: "Try the " + moneyOutput(repair.fee_ceiling_cents) + " fee limit",
      changes: [[fee, repair.fee_ceiling_cents]],
    });
  trials.push({ label: "Test 80% paired yield", changes: [[["tooling", "paired_yield_percent"], 80]] });
  if (index >= 0 && !options[index].fee_included)
    trials.push({ label: "Clear the refurbish fee", changes: [[fee, null]] });
  const heading =
    result.cycles == null
      ? "Enter the expected share of usable pairs."
      : result.pairs + " usable pairs require " + result.cycles + " starts.";
  const note = repair
    ? "Refurbishment needs " +
      repair.required_min +
      " minutes including setup and downtime. The shift has " +
      result.free_min +
      " minutes after commitments."
    : "Check the yield and the refurbishment option before comparing time.";
  const money =
    repair?.over_target_cents == null
      ? "Cost stays unknown until the fee and all separate charges have values."
      : repair.over_target_cents > 0
        ? "The total is " +
          moneyOutput(repair.over_target_cents) +
          " above target. Extra time alone cannot close that gap."
        : "The total meets the cost target. Check the time and tool life separately.";
  return { heading, note, money, trials };
}

type Props = { plan: Simulation; preview: (values: Inputs) => void; busy: boolean; dirty: boolean };
export function PlanGuide({ plan, preview, busy, dirty }: Props) {
  const { heading, note, money, trials } =
    plan.sector === "spares" ? spareExample(plan) : toolingExample(plan);
  return (
    <section className="desk-panel plan-guide" aria-label="Guided comparison">
      <div>
        <small>{dirty ? "Previous run" : "Sample data"} · No supplier quote required</small>
        <div aria-live="polite" aria-atomic="true">
          <h2 dir="auto">{heading}</h2>
          <p dir="auto">{note}</p>
          <p dir="auto">{money}</p>
        </div>
        <details className="desk-fold">
          <summary>How the example works</summary>
          {plan.sector === "spares" ? (
            <>
              <p>
                Subtract reservations from stock, then apply each dated change. A negative balance signals a
                shortage even if a later receipt fills it.
              </p>
              <p>
                Each job uses the mill, operator and inspector together at the start. Each station opens at
                minute zero and stops when its time runs out.
              </p>
              <p>
                Subtract freight, qualification and other costs from the original lot budget. Divide the rest
                by the number of pieces and round down to cents.
              </p>
            </>
          ) : (
            <>
              <p>
                Divide the usable pairs needed in each size by the expected yield. Round up each size before
                adding the starts together.
              </p>
              <p>
                Shift time covers earlier commitments, setup for each size, production and downtime. It cannot
                promise a delivery date.
              </p>
              <p>
                Multiply the target price by the number of usable pairs. Subtract setup, production and
                separate charges to find the highest fee for this option.
              </p>
            </>
          )}
          <p>The shared schedule and finance views use separate practice orders.</p>
        </details>
      </div>
      <div>
        <h3>Try one change</h3>
        <p>
          {dirty
            ? "Run or reset your edits before trying a change."
            : "Each button runs a comparison. Other assumptions stay in place."}
        </p>
        <div className="desk-actions">
          {trials.map(({ label, changes }) => {
            const available =
              changes.length > 0 && changes.every(([path]) => readPath(plan.inputs, path) !== undefined);
            if (!available) return null;
            const same = changes.every(([path, value]) => readPath(plan.inputs, path) === value);
            return (
              <button
                type="button"
                className="btn sm"
                key={label}
                disabled={busy || dirty || same}
                onClick={() => preview(applyEdits(plan.inputs, changes))}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
