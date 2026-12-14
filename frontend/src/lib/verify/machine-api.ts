/**
 * Machine-inventory client for the Verify surface — the REAL org-owned machine
 * registry (backend/src/api/machine_inventory.py, mounted at
 * /api/v1/machine-inventory). Every call goes SAME-ORIGIN through the Next authed
 * proxy (`/api/proxy/machine-inventory/*`), so the httpOnly session cookie
 * authenticates it and no API key ever touches the browser.
 *
 * Honesty: every capability is a USER declaration (`provenance: "user"`), never a
 * measurement of the machine. Absent inventory → an empty list, byte-identical to
 * the feature unused.
 */
import { browserWorkspace, UNCONFIRMED_WORKSPACE, workspaceFetch } from "../workspace-binding.ts";
import { API_BASE } from "@/lib/api-base";

/** Where a saved value came from when it isn't the shop's own: the maker's
 *  published spec (`maker_spec`), or materials read conservatively from what
 *  the maker says the machine is for (`maker_described`). The server sets it
 *  for a catalog machine's values while they're unedited; a field without a
 *  label is the shop's own declaration. */
export interface FieldProvenance {
  source: "maker_spec" | "maker_described";
  catalog: string;
  maker: string;
  url: string;
  note: string;
  checked: string;
}

/** One owned machine as the backend serializes it (machine_to_public). */
export interface OwnedMachine {
  id: string;
  name: string | null;
  process: string;
  count: number | null;
  max_workpiece_kg: number | null;
  hourly_rate_usd: number | null;
  capital_frac: number | null;
  capabilities: Record<string, unknown>;
  materials: string[] | null;
  /** Declared materials kept as typed that ScaleCAD doesn't price yet (brass, bronze, copper: op-03). */
  materials_not_priced?: string[];
  material_thickness_map: Record<string, unknown> | null;
  notes: string | null;
  /** Hours available a year (shifts × hours a shift × days); null: the default, said as assumed. */
  schedule?: { shifts: number; hours_per_shift: number; days_per_year: number } | null;
  /** The hours it (× count) is available a year, and whether they are set or assumed. */
  available?: { hours: number; count: number; shifts: number; hours_per_shift: number; days_per_year: number; set: boolean; text: string } | null;
  provenance: "user";
  /** Values still exactly as the maker publishes them, labelled. */
  field_provenance?: Partial<Record<"max_workpiece_kg" | "materials", FieldProvenance>>;
  created_at: string | null;
  updated_at: string | null;
}

export interface MachineListPage {
  machines: OwnedMachine[];
  next_cursor: string | null;
}

/** Match the inventory service's default of one machine per undeclared count. */
export function countMachines(machines: readonly Pick<OwnedMachine, "count">[]): number {
  return machines.reduce((total, machine) => total + (machine.count ?? 1), 0);
}

/** Body for POST/PATCH — only `process` is required by the backend on create. */
export interface MachineInput {
  name?: string | null;
  process: string;
  count?: number | null;
  max_workpiece_kg?: number | null;
  hourly_rate_usd?: number | null;
  capital_frac?: number | null;
  capabilities?: Record<string, unknown> | null;
  materials?: string[] | null;
  material_thickness_map?: Record<string, unknown> | null;
  notes?: string | null;
  schedule?: { shifts: number; hours_per_shift: number; days_per_year: number } | null;
}

export interface MachineImportSummary {
  imported: number;
  skipped: number;
  total: number;
  errors: { line: number; reason: string }[];
}

const BASE = `${API_BASE}/machine-inventory`;

/** Relay the backend's structured error `detail` as the thrown Error message. */
async function toError(res: Response): Promise<Error> {
  const body = await res.json().catch(() => null);
  const detail =
    (body && (body.detail || body.message)) || `Request failed (${res.status})`;
  return new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
}

export async function listMachines(): Promise<MachineListPage> {
  // All three callers use this as the complete declared floor, not one page.
  // ponytail: loads inventory in memory; use paginated UI/server summaries if fleets outgrow it.
  const machines: OwnedMachine[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const res = await workspaceFetch(cursor ? `${BASE}?cursor=${encodeURIComponent(cursor)}` : BASE, { cache: "no-store" });
    if (!res.ok) throw await toError(res);
    const page: MachineListPage = await res.json();
    machines.push(...page.machines);
    cursor = page.next_cursor;
    if (cursor) {
      if (seen.has(cursor)) throw new Error("Machine inventory pagination stalled. Retry loading your inventory.");
      seen.add(cursor);
    }
  } while (cursor);
  return { machines, next_cursor: null };
}

export async function getMachine(id: string): Promise<OwnedMachine> {
  const res = await workspaceFetch(`${BASE}/${encodeURIComponent(id)}`, {
    cache: "no-store",
  });
  if (!res.ok) throw await toError(res);
  return res.json();
}

export async function createMachine(input: MachineInput): Promise<OwnedMachine> {
  const res = await workspaceFetch(BASE, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await toError(res);
  return res.json();
}

export async function updateMachine(
  id: string,
  patch: Partial<MachineInput>
): Promise<OwnedMachine> {
  const res = await workspaceFetch(`${BASE}/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw await toError(res);
  return res.json();
}

export async function deleteMachine(id: string): Promise<void> {
  const res = await workspaceFetch(`${BASE}/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  if (!res.ok) throw await toError(res);
}

/** Bulk CSV import. Partial success is honest: 200 with per-line errors. */
export async function importMachinesCsv(
  file: File
): Promise<MachineImportSummary> {
  if (browserWorkspace.identity() && !(await browserWorkspace.confirmUpload())) throw new Error(UNCONFIRMED_WORKSPACE);
  const form = new FormData();
  form.append("file", file);
  const res = await workspaceFetch(`${BASE}/import`, { method: "POST", body: form });
  if (!res.ok) throw await toError(res);
  return res.json();
}

/** The exact CSV header a customer produces for a machine-inventory import. */
export async function machineImportTemplate(): Promise<string> {
  const res = await workspaceFetch(`${BASE}/import/template`, { cache: "no-store" });
  if (!res.ok) throw await toError(res);
  return res.text();
}

/** Engine process ids the org OWNS in-house — fed to /validate/cost so those
 *  routes are costed at the MARGINAL machine rate (owned capital is sunk). */
export function ownedProcessesFrom(machines: OwnedMachine[]): string[] {
  return Array.from(new Set(machines.map((m) => m.process).filter(Boolean)));
}

/** A machine's declared work envelope, read verbatim from its capability bag —
 *  a USER declaration, never a measurement. Returns null when undeclared. */
export function envelopeSummary(m: OwnedMachine): string | null {
  const cap = m.capabilities || {};
  const n = (k: string): number | null => {
    const v = cap[k];
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  };
  // One lathe representation across engine, API and form: swing_dia + between_centers.
  const swing = n("swing_dia");
  const between = n("between_centers");
  if (swing != null || between != null) {
    return `Ø${swing ?? "?"} × ${between ?? "?"} mm swing`;
  }
  const x = n("x") ?? n("bed_x") ?? n("platen_x");
  const y = n("y") ?? n("bed_y") ?? n("platen_y");
  const z = n("z") ?? n("daylight");
  if (x != null && y != null) {
    return z != null ? `${x} × ${y} × ${z} mm` : `${x} × ${y} mm`;
  }
  return null;
}
