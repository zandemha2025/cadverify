export function capabilityEmpty(machineCount: number | null, evaluatedParts: number | null, severalChanges: number): { title: string; detail: string; action: "machines" | "check" | null } {
  if (machineCount === 0) return {
    title: "Add your machines to compare capability changes",
    detail: "Declare your machines, then re-check parts against them.",
    action: "machines",
  };
  if (machineCount == null || evaluatedParts == null) return {
    title: "Capability comparison is not ready",
    detail: "Machine inventory and part evaluations must load before this comparison can be confirmed.",
    action: null,
  };
  if (evaluatedParts === 0) return {
    title: "Check parts against your machines first",
    detail: "No evaluated parts are available to compare capability changes yet.",
    action: "check",
  };
  return {
    title: "No single change unlocks an evaluated part",
    detail: severalChanges > 0
      ? `${severalChanges} ${severalChanges === 1 ? "part needs" : "parts need"} several changes; check each against a proposed machine.`
      : "No evaluated part is blocked by one missing capability.",
    action: null,
  };
}
