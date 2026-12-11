import { conditionsChangedSinceRun, hasServiceConditions, storedServiceEnvironment } from "../../../lib/verify/service-conditions.ts";
import { specsChangedSinceRun } from "./specs.ts";
import type { PartData } from "./ctx";

/** Compare saved inputs with the shown check, never with unsaved form drafts. */
export function requirementsStatus(data: Pick<PartData, "cost" | "runEnvironment" | "context" | "decision" | "source">): { changed: string | null; conditionsUnconfirmed: boolean } | null {
  if (!data.cost) return null;
  const reason = data.decision?.is_stale ? data.decision.stale_reason?.split(":")[0] : null;
  const changed = [];
  if (reason === "conditions_changed" || (data.runEnvironment && conditionsChangedSinceRun(data.runEnvironment, data.context))) changed.push("conditions");
  if (reason === "part_specs_changed" || specsChangedSinceRun(data.cost, data.context?.part_specs)) changed.push("specs");
  // Saved records retain only the first stale reason and no exact checked environment.
  const conditionsUnconfirmed = !changed.includes("conditions") && data.source === "saved" && data.decision?.is_stale === true &&
    (hasServiceConditions(storedServiceEnvironment(data.context)) || data.cost.verification?.environment_declared === true);
  return changed.length || conditionsUnconfirmed ? { changed: changed.length ? changed.join(" and ") : null, conditionsUnconfirmed } : null;
}
