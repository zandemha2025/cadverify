import { R } from "../routes.ts";

const isId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9_-]{1,96}$/.test(value);

export type CheckReceipt = {
  mesh_hash: string | null;
  cost_decision_id?: string | null;
  cost_error?: string | null;
  analysis_id?: string | null;
  geometry_invalid?: string | null;
};

/** Measured and priced are separate outcomes, even when the job is done. */
export function completedCheck(check: CheckReceipt) {
  const key = check.mesh_hash;
  const price = check.cost_decision_id;
  const priceHref = check.geometry_invalid == null && check.cost_error == null &&
    isId(price) && key && /^[a-f0-9]{64}$/i.test(key) ? R.part(key, price) : null;
  const analysisHref = isId(check.analysis_id) ? R.analysis(check.analysis_id) : null;
  const detail = check.geometry_invalid != null ? "Not a closed solid"
    : priceHref ? "Ready" : check.cost_error != null ? "Pricing didn’t finish" : "No confirmed price record";
  return { priceHref, analysisHref, detail };
}

export type AnswerArrival = {
  isCurrent: () => boolean;
  report: () => void;
};

// A tab can navigate to only one result at a time. The arriving page owns
// the callback through a failed read and Retry. No link carries this intent.
let pending: { href: string; arrival: AnswerArrival } | null = null;

export function openSavedAnswer(href: string, isCurrent: () => boolean, report: () => void) {
  let counted = false;
  pending = { href, arrival: {
    isCurrent,
    report() {
      if (counted || !isCurrent()) return;
      counted = true;
      report();
    },
  } };
}

export function takeSavedAnswer(key: string, record: string | null): AnswerArrival | null {
  const intent = pending;
  pending = null;
  return record && intent?.href === R.part(key, record) && intent.arrival.isCurrent() ? intent.arrival : null;
}

type Price = { id: string; mesh_hash: string };
type Listed = { id: string; what_if?: string | null };

/** A requested record is exact. Only a visit without a record asks for the current price. */
export async function readPartPrice<T extends Price>(
  key: string, requested: string | null, records: readonly Listed[], read: (id: string) => Promise<T>,
): Promise<{ latest: T | null; latestError: string | null }> {
  const current = records.find(r => !r.what_if) ?? records[0];
  const id = requested ?? current?.id;
  if (id === undefined) return { latest: null, latestError: null };
  if (isId(id)) {
    const found = await read(id).catch(() => null);
    if (found?.id === id && found.mesh_hash === key) return { latest: found, latestError: null };
  }
  return { latest: null, latestError: "We couldn’t open this saved price for this part. Try again or check your workspace and records." };
}
