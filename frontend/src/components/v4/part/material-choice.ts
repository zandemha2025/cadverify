import type { StoredPhaseName } from "./stored-check-model";

interface MaterialEvidence {
  material_class?: string | null;
  assumptions?: readonly { name: string; provenance: string }[] | null;
}

/** Carry only a user choice into another price request. CAD and model defaults can change. */
export function declaredMaterial(cost?: MaterialEvidence | null): string | undefined {
  const choice = cost?.assumptions?.find((a) => a.name === "material_class");
  return choice?.provenance === "USER" ? cost?.material_class ?? undefined : undefined;
}

/** The displayed fallback is not evidence that someone chose it. */
export function selectedMaterial(check: { materialChosen: boolean; materialClass: string }): string | null {
  return check.materialChosen ? check.materialClass : null;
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
