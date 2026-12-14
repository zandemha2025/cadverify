import type { Usage } from "./domain.ts";
import { readPath, rowsAt, type Inputs, type Saved, type Simulation } from "./simulation.ts";

export const worksheetLabels: Record<string, string> = {
  uses: "Family uses",
  demand: "Demand by week",
  sites: "Site permissions",
  evidence: "Material reports",
  usages: "Part uses",
  inspections: "Lot measurements",
  offers: "Supply costs",
  plants: "Plant scope",
  movements: "Stock movements",
};

export function worksheetChoices(inputs: Inputs, historical: boolean) {
  if (historical || inputs.returns) return [];
  return Object.keys(worksheetLabels).filter((key) => readPath(inputs, ["sheets", key]) != null);
}

/** Keep the rows as assumptions. Only explicitly selected files leave this draft. */
export function detachWorksheets(inputs: Inputs, names: string[]): Inputs {
  if (!names.length) return inputs;
  const draft = { ...inputs };
  const sheets = { ...(inputs.sheets as Inputs) };
  for (const name of names) delete sheets[name];
  if (Object.keys(sheets).length) draft.sheets = sheets;
  else delete draft.sheets;
  return draft;
}

export function matchReference(plan: Simulation, usage: Usage) {
  const next = structuredClone(plan.inputs);
  const drawing = usage.design.revision;
  if (!usage.active) throw new Error("Choose an active part version.");
  if (plan.sector === "spares") {
    const duty = readPath(next, ["spares", "scope", "duty"]);
    const target = rowsAt(next, ["spares", "usages"]).filter(
      (row) => row.duty === duty && row.criticality === "noncritical",
    );
    if (
      target.length !== 1 ||
      usage.duty !== duty ||
      drawing !== target[0].revision ||
      drawing !== readPath(next, ["spares", "baseline", "drawing"])
    )
      throw new Error(
        "Use one noncritical label holder with the same duty and drawing. Keep other parts outside the trial.",
      );
    Object.assign(target[0], {
      match: "id",
      part: usage.design.part_number,
      site: usage.site,
      geometry: usage.mesh_hash,
      program: usage.program,
      variant: usage.variant,
      occurrence: usage.occurrence,
    });
    (readPath(next, ["spares", "cost"]) as Inputs).price_cents = null;
  } else {
    const tool = readPath(next, ["tooling", "tool", "fixture"]);
    const target = rowsAt(next, ["tooling", "uses"]).filter((row) => row.fixture === tool);
    if (
      !tool ||
      !target.length ||
      target.some((row) => row.revision !== drawing) ||
      usage.site !== readPath(next, ["tooling", "facility", "site"]) ||
      usage.requirements.process !== readPath(next, ["tooling", "process"]) ||
      usage.requirements.quantity !== readPath(plan.report.sector, ["pairs"])
    )
      throw new Error(
        "Check the fixture, plant, process, pair count and drawing. Only matching uses can share the CAD reference.",
      );
    for (const row of target) row.mesh = usage.mesh_hash;
  }
  return next;
}

const header =
  "invoice,order_line,use_id,use_version,site,fixture,revision,currency,production_ref,inspection_ref,event_at,scheduled_start,actual_start,due_at,shipped_at,received_at,accepted_pairs,rejected_left,rejected_right,rework_minutes,downtime_minutes,discarded_cycles,final_cost,status";
export function anchor(saved: Saved) {
  const existing = readPath(saved.inputs, ["returns"]);
  const field = (k: string, fallback: string | number) => readPath(existing, [k]) ?? fallback;
  return {
    scenario_id: saved.id,
    version: field("version", saved.version),
    input_sha256: field("input_sha256", saved.input_sha256),
    result_sha256: field("result_sha256", saved.result_sha256),
  };
}

function cell(v: unknown) {
  const value = String(v ?? "");
  if (/^[\s=+@-]/.test(value) || /[\r\n\t]/.test(value))
    throw new Error("Use plain text references without leading operators or spaces.");
  return /[",]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
}

export function template(saved: Saved) {
  const tool = (...path: string[]) => readPath(saved.inputs, ["tooling", ...path]);
  const scope: Record<string, unknown> = {
    order_line: tool("order"),
    use_id: saved.usage_id ?? saved.id,
    use_version: saved.usage_version ?? anchor(saved).version,
    site: tool("facility", "site"),
    fixture: tool("tool", "serial"),
    revision: tool("tool", "revision"),
    currency: "USD",
  };
  const row = header.split(",").map((key) => cell(scope[key]));
  return header + "\r\n" + row.join(",") + "\r\n";
}

export async function readSheet(file: File) {
  if (!file.size || file.size > 500000) throw new Error("Choose a UTF-8 CSV up to 500,000 bytes.");
  const bytes = await file.arrayBuffer();
  const csv = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const file_sha256 = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { file_sha256, csv };
}

export async function readReturn(saved: Saved, file: File) {
  return { ...saved.inputs, returns: { ...anchor(saved), ...(await readSheet(file)) } };
}
