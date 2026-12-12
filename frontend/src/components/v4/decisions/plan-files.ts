import type { Usage } from "./domain.ts";
import { readPath, rowsAt, type Inputs, type Saved, type Simulation } from "./simulation.ts";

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
  const row = [
    "00019",
    tool("order"),
    saved.usage_id ?? saved.id,
    saved.usage_version ?? anchor(saved).version,
    tool("facility", "site"),
    tool("tool", "serial"),
    tool("tool", "revision"),
    "USD",
    "MES-1",
    "Q-1",
    "2026-05-12T00:00:00Z",
    "2026-05-09T12:00:00Z",
    "2026-05-09T12:30:00Z",
    "2026-05-10T23:59:00Z",
    "2026-05-11T00:00:00Z",
    "2026-05-11T11:00:00Z",
    readPath(saved.report.sector, ["pairs"]),
    2,
    3,
    11,
    13,
    5,
    "",
    "paid",
  ];
  return header + "\r\n" + row.map(cell).join(",") + "\r\n";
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
