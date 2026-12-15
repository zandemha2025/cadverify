/**
 * The part URL holds a view, priced quantity, selected grade and any open
 * problem. Local edits replace the current entry so Back returns to the
 * previous page. Following a search result can open a new view on the same
 * saved record.
 */

import { R } from "../routes.ts";
import { selectedGrade } from "../workbench/cost-url.ts";
import type { CostRoute } from "./cost-selection";
import type { Lens } from "./ctx";

const LENS_KEYS: Lens[] = ["make", "cost", "use", "shop", "decide"];

export type PartDestination = { lens: Lens; qty: number | null; grade: CostRoute | null };

export function openingView(query: Pick<URLSearchParams, "get">): PartDestination {
  const lens = query.get("lens") as Lens | null;
  const n = Number(query.get("qty"));
  const qty = Number.isFinite(n) && n >= 1 ? Math.round(n) : null;
  return {
    lens: lens && LENS_KEYS.includes(lens) ? lens : qty ? "cost" : "make",
    qty,
    grade: selectedGrade(query),
  };
}

/** Only an absent record can open a local upload or the latest saved price.
 * A blank or repeated record must go through the unavailable-price path. */
export function openingRecord(query: Pick<URLSearchParams, "getAll">): string | null {
  const records = query.getAll("record");
  return records.length > 1 ? "" : records[0] ?? null;
}

export interface PartView {
  lens: string;
  q: number;
  /** The quantities the record priced; qty is kept only when it is one of them. */
  qs: number[];
  grade?: CostRoute | null;
}

function viewSearch(u: URLSearchParams, lens: string, qty: number | null, grade?: CostRoute | null) {
  u.set("lens", lens);
  if (qty != null && Number.isSafeInteger(qty) && qty > 0) u.set("qty", String(qty));
  else u.delete("qty");
  if (grade) {
    u.set("proc", grade.process);
    u.set("material", grade.material);
  } else if (grade === null) {
    u.delete("proc");
    u.delete("material");
  }
  return "?" + u.toString();
}

export function partViewHref(key: string, record: string | null, lens: Lens, qty: number | null, grade: CostRoute | null) {
  const params = new URLSearchParams();
  if (record != null) params.set("record", record);
  return R.part(key) + viewSearch(params, lens, qty, grade);
}

/** Keep the record and problem parameters when the person changes the open price. */
export function partSearch(search: string, view: PartView): string {
  return viewSearch(new URLSearchParams(search), view.lens, view.qs.includes(view.q) ? view.q : null, view.grade);
}
