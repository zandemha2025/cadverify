import { planValueError, toolingActions } from "./plan-new.ts";
import { minor, moneyOutput, rowsAt, type Inputs, type SectorResult } from "./simulation.ts";

type Cost = Pick<NonNullable<SectorResult["options"]>[number], "total_cents" | "over_target_cents">;

export function toolingCostNote(option?: Cost) {
  if (!option) return "Enter a yield to calculate the order cost.";
  if (option.total_cents == null) return "Cost stays unknown until the fee and all separate charges have values.";
  if (option.over_target_cents == null)
    return "The total is " + moneyOutput(option.total_cents) + ". No target entered.";
  if (option.over_target_cents > 0)
    return "The total is " + moneyOutput(option.over_target_cents) + " above target. Extra time alone cannot close that gap.";
  return "The total meets the cost target. Check the time and tool life separately.";
}

export function toolingRows(inputs: Inputs) {
  if (!inputs.tooling || inputs.returns) return null;
  const tool = inputs.tooling as Inputs;
  const sizes = Object.keys(tool.accepted_pairs as Inputs);
  const linked = new Set(rowsAt(tool, ["uses"]).map((row) => row.size));
  for (const size of Object.keys(tool.pieces ?? {})) linked.add(size);
  const actions = rowsAt(tool, ["options"]).map((row) => String(row.action));
  const invoiceLock = !tool.invoice_route && rowsAt(tool, ["invoices"]).length > 0;
  return {
    sizeSlots: 100 - sizes.length,
    invoiceLock,
    available: invoiceLock ? [] : Object.keys(toolingActions).filter((action) => !actions.includes(action)),
    removableSizes: sizes.length === 1 ? [] : sizes.filter((size) => !linked.has(size)),
    removableActions: invoiceLock || actions.length === 1
      ? []
      : actions.filter((action) => action !== tool.estimate_route && action !== tool.invoice_route),
  };
}

export function editToolingRows(draft: Inputs, data: FormData) {
  if (!["new_size", "new_action", "drop_size", "drop_action"].some((key) => data.has(key))) return;
  const rows = toolingRows(draft);
  if (!rows) throw new Error("Start a new estimate before changing the order.");
  const tool = draft.tooling as Inputs;
  const pairs = new Map(Object.entries(tool.accepted_pairs as Inputs));
  const values = (name: string) => data.getAll(name).map((value) => String(value).trim());
  const drops = values("drop_action");
  if (drops.some((action) => !rows.removableActions.includes(action)))
    throw new Error("Keep the alternative linked to this order.");
  const options = rowsAt(tool, ["options"]).filter((row) => !drops.includes(String(row.action)));
  for (const size of values("drop_size")) {
    if (!rows.removableSizes.includes(size)) throw new Error("Keep sizes linked to a use or piece count.");
    pairs.delete(size);
  }
  function count(value: string, positive = false) {
    const error = planValueError(positive ? "positive" : "count", value);
    if (error) throw new Error(error);
    return Number(value);
  }
  const quantities = values("new_pairs");
  values("new_size").forEach((size, index) => {
    const error = planValueError("text", size);
    if (error) throw new Error(error);
    if (pairs.has(size)) throw new Error("Size " + size + " is already in the order. Edit its quantity instead.");
    pairs.set(size, count(quantities[index] ?? "", true));
  });
  const stops = values("new_stop");
  const cycles = values("new_cycles");
  const fees = values("new_fee");
  values("new_action").forEach((action, index) => {
    if (!rows.available.includes(action) || options.some((row) => row.action === action))
      throw new Error("Choose a different alternative for each row.");
    const fee = fees[index] ?? "";
    const error = fee && planValueError("amount", fee);
    if (error) throw new Error(error);
    options.push({
      action, fee_cents: minor(fee),
      stop_min: count(stops[index] ?? ""),
      available_cycles: count(cycles[index] ?? ""),
    });
  });
  if (!pairs.size || pairs.size > 100 || !options.length)
    throw new Error("Keep 1 to 100 sizes and at least one alternative.");
  tool.accepted_pairs = Object.fromEntries(pairs);
  tool.options = options;
}
