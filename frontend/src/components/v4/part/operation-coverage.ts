import type { CostEstimate } from "@/lib/api";

/** Keep legacy prices unless the record names an omission. Recheck registered
 * lines on read so a stale completion flag cannot put a blank on the chart. */
export function missingOperations(e: CostEstimate): string[] {
  const missing = new Set<string>();
  if (e.missing_operations !== undefined) {
    if (!validNames(e.missing_operations)) return ["operation_scope"];
    for (const key of e.missing_operations) missing.add(key);
  }
  const scope = e.operation_scope;
  if (e.finish_machining_excluded || scope?.output === "near_net_blank") missing.add("finish_machining");
  if ("operation_scope" in e) {
    if (!scope || !validNames(scope.required) || !scope.required.length ||
        (scope.output !== undefined && scope.output !== "finished_part" && scope.output !== "near_net_blank")) {
      missing.add("operation_scope");
    } else {
      for (const key of scope.required) {
        const amount = e.line_items?.[key];
        if (!Number.isFinite(amount) || amount < 0) missing.add(key);
      }
    }
  }
  if (e.route_complete !== undefined && e.route_complete !== true && !missing.size) missing.add("operation_scope");
  return [...missing];
}

function validNames(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((name) => typeof name === "string" && name.trim());
}
