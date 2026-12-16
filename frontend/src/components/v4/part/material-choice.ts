import type { StoredPhaseName } from "./stored-check-model";

interface MaterialEvidence {
  material_class?: string | null;
  material_inference?: { material_class: string } | null;
  assumptions?: readonly { name: string; provenance: string }[] | null;
}

type CheckChoice = { materialChosen: boolean; materialClass: string };

/** The same material can be a CAD annotation, an estimate or a user choice. */
export function materialSource(cost?: MaterialEvidence | null): "USER" | "CAD" | "INFERRED" | "DEFAULT" | null {
  if (!cost?.material_class) return null;
  const source = cost.assumptions?.find((a) => a.name === "material_class")?.provenance;
  if (source === "USER" || source === "CAD") return source;
  if (cost.material_inference?.material_class === cost.material_class) return "INFERRED";
  return source === "DEFAULT" ? "DEFAULT" : null;
}

/** Carry only a user choice into another price request. CAD and model defaults can change. */
export function declaredMaterial(cost?: MaterialEvidence | null): string | undefined {
  return materialSource(cost) === "USER" ? cost?.material_class ?? undefined : undefined;
}

/** The displayed fallback is not evidence that someone chose it. */
export function selectedMaterial(check: CheckChoice): string | null {
  return check.materialChosen ? check.materialClass : null;
}

/** null explicitly requests automatic pricing. Only an absent record can fall back to the latest saved choice. */
export function recheckMaterial(requested: string | null | undefined, active: CheckChoice | null, cost?: MaterialEvidence | null) {
  if (requested !== undefined) return requested;
  if (active) return selectedMaterial(active);
  return cost ? declaredMaterial(cost) ?? null : undefined;
}

export function canPickStoredMaterial(phase: StoredPhaseName): boolean {
  return phase === "hashing" || phase === "uploading" || phase === "finishing";
}

export function storedOptions(input: { materialClass?: string; orientation: string | null }) {
  return {
    ...(input.materialClass != null ? { material_class: input.materialClass } : {}),
    ...(input.orientation != null ? { orientation: input.orientation } : {}),
  };
}
