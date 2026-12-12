import type { Decision, Estimate, Requirements, Usage } from "./domain";

export function activeDecision(row: Usage) {
  return row.decision && row.decision.status !== "superseded" ? row.decision.id : null;
}

export function batchLine(row: Usage) {
  return { usage_id: row.id, expected_version: row.version, expected_decision_id: activeDecision(row) };
}

/** Carry an explicit selection across a reread only if its scope and predecessor still match. */
export function currentSelection(selected: Usage[], items: Usage[]) {
  return selected.flatMap((prior) => {
    const row = items.find((item) => item.id === prior.id);
    if (
      !row ||
      !row.active ||
      !row.permissions.includes("write") ||
      prior.org_id !== row.org_id ||
      prior.version !== row.version ||
      prior.requirements_hash !== row.requirements_hash ||
      prior.mesh_hash !== row.mesh_hash ||
      activeDecision(prior) !== activeDecision(row)
    )
      return [];
    return [row];
  });
}

export type BatchResult = {
  files: number;
  decisions: (Decision & {
    estimate?: Estimate | null;
    snapshot: {
      org_id: string;
      usage_id: string;
      mesh_hash: string;
      version: number;
      requirements_hash: string;
    };
  })[];
};

export function batchMatches(rows: Usage[], result: BatchResult) {
  if (
    !rows.length ||
    rows.length > 20 ||
    !Array.isArray(result?.decisions) ||
    rows.length !== result.decisions.length
  )
    return false;
  if (
    new Set(rows.map((row) => row.id)).size !== rows.length ||
    new Set(rows.map((row) => row.mesh_hash)).size !== result.files
  )
    return false;
  if (new Set(result.decisions.map((r) => r?.id)).size !== rows.length) return false;
  return rows.every((row, i) => {
    const decision = result.decisions[i];
    const scope = decision?.snapshot;
    return (
      !!decision?.id &&
      !!decision.snapshot_hash &&
      decision.version === row.version &&
      scope?.usage_id === row.id &&
      scope.org_id === row.org_id &&
      scope.version === row.version &&
      scope.mesh_hash === row.mesh_hash &&
      scope.requirements_hash === row.requirements_hash
    );
  });
}

export function demandSummary(r: Requirements) {
  if (
    !r.demand_year ||
    !Number.isInteger(r.demand_year) ||
    r.demand_year < 1900 ||
    r.demand_year > 9999 ||
    !r.demand_basis
  )
    return null;
  const positive = (n?: number): n is number => !!n && n > 0 && Number.isSafeInteger(n);
  let units: bigint;
  if (r.demand_basis === "bom") {
    if (
      r.annual_volume != null ||
      !r.parent_assembly?.trim() ||
      !positive(r.bom_roots_per_year) ||
      !positive(r.units_per_parent)
    )
      return null;
    units = BigInt(r.bom_roots_per_year) * BigInt(r.units_per_parent);
  } else {
    if (
      !["repair", "replacement", "flat"].includes(r.demand_basis) ||
      !positive(r.annual_volume) ||
      r.bom_roots_per_year != null
    )
      return null;
    units = BigInt(r.annual_volume);
  }
  return units.toLocaleString("en-US") + " " + (units === BigInt(1) ? "unit" : "units") + " in " + r.demand_year;
}
