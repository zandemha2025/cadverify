import type { RecordFilter } from "./facts";

/** Keep the selection visible after refresh without caching costs or replaying every cursor. */
export function includeSelected<T extends { id: string }>(page: T[] | null, id: string | null, detail: T | null) {
  if (!page || !detail || detail.id !== id || page.some((row) => row.id === id)) return page;
  return [detail, ...page];
}

export function recordFilter(query: string): RecordFilter {
  const show = new URLSearchParams(query).get("show");
  return show === "review" || show === "decided" || show === "stale" ? show : "all";
}

export function withFilter(path: string, query: string, filter: RecordFilter) {
  const params = new URLSearchParams(query);
  if (filter === "all") params.delete("show");
  else params.set("show", filter);
  return params.size ? path + "?" + params : path;
}
