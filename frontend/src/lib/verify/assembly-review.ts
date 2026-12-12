import type { AssemblyAnalysis, InterferenceBlock, InterferencePair, PartAnalysis, PartInstance } from "./assembly";

export function selectedEstimate(part: PartAnalysis | null) {
  const cost = part?.should_cost;
  if (!part || part.error || part.cots?.is_cots || cost?.status !== "OK") return null;
  const choice = cost.make_now_process;
  return cost.estimates?.find((e) => e.process === choice && !!choice) ?? null;
}

export function unitPrice(part: PartAnalysis | null): number | null {
  if (!part || part.error || part.should_cost?.status !== "OK") return null;
  const amount = part.cots?.is_cots ? part.cots.buy_price_usd : selectedEstimate(part)?.unit_cost_usd;
  return amount != null && Number.isFinite(amount) && amount > 0 ? amount : null;
}

interface CostGroup {
  key: string;
  name: string;
  instances: PartInstance[];
  analysis: PartAnalysis | null;
  unit: number | null;
}

/** A label can refer to several different designs. A group is for navigation only. */
export function reviewAssembly(parts: PartInstance[], analysis?: AssemblyAnalysis | null) {
  const byId = new Map((analysis?.per_part ?? []).map((p) => [p.id, p]));
  const skipped = new Map((analysis?.not_analyzed ?? []).map((p) => [p.id, p]));
  const grouped = new Map<string, CostGroup>();
  let make = 0;
  let buy = 0;
  let subtotal = 0;
  for (const part of parts) {
    const pricedPart = byId.get(part.id) ?? null;
    const name = part.name || part.occurrence || part.id;
    const key = pricedPart?.design_id ?? skipped.get(part.id)?.design_id ?? "label:" + name;
    const unit = unitPrice(pricedPart);
    if (unit != null) {
      subtotal += unit;
      if (pricedPart?.cots?.is_cots) buy++;
      else make++;
    }
    const known = grouped.get(key);
    if (!known) {
      grouped.set(key, { key, name, instances: [part], analysis: pricedPart, unit });
    } else {
      known.instances.push(part);
      if (unit !== known.unit || !!known.analysis?.cots?.is_cots !== !!pricedPart?.cots?.is_cots) {
        known.unit = null;
        known.analysis = null;
      }
    }
  }
  const groups = [...grouped.values()].sort(
    (a, b) => (b.instances[0]?.world?.volume ?? 0) - (a.instances[0]?.world?.volume ?? 0),
  );
  const priced = make + buy;
  const total = priced > 0 && priced === parts.length && Number.isFinite(subtotal) ? subtotal : null;
  return { groups, byId, skipped, make, buy, priced, total };
}

const measured = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 5 });

export function pairMeasurement(pair: InterferencePair): string {
  const { min_gap_mm: gap, overlap_volume_mm3: volume, penetration_vertices: count } = pair;
  if (pair.type === "contact") {
    return gap != null && Number.isFinite(gap) && gap >= 0 ? measured.format(gap) + " mm gap" : "Gap unavailable";
  }
  if (volume != null && Number.isFinite(volume) && volume > 0) return measured.format(volume) + " mm³";
  if (count > 0) return count.toLocaleString("en-US") + (count === 1 ? " vertex inside" : " vertices inside");
  return "Volume unavailable";
}

export function scanCoverage(scan: InterferenceBlock, parts: number) {
  const omitted = parts - scan.meshed_parts;
  const unresolved = scan.pairs_unresolved;
  const issues: string[] = [];
  if (omitted > 0) issues.push(omitted + (omitted === 1 ? " part" : " parts") + " without a mesh");
  if (unresolved === undefined) issues.push("this earlier scan lacks coverage details");
  else if (unresolved > 0) issues.push(unresolved + (unresolved === 1 ? " unresolved pair" : " unresolved pairs"));
  if (scan.deadline_reached) issues.push("time limit reached");
  if (scan.pairs_capped) issues.push("pair limit reached");
  if (!issues.length && scan.pairs_checked !== scan.candidate_pairs) issues.push("some pairs were skipped");
  const verb = unresolved === undefined ? "attempted" : "measured";
  const summary =
    scan.pairs_checked +
    " of " +
    scan.candidate_pairs +
    " candidate pairs " +
    verb +
    ". Contact threshold " +
    measured.format(scan.contact_tolerance_mm) +
    " mm.";
  return {
    summary,
    warning: issues.length ? "Incomplete scan. " + issues.join(", ") + ". Clearance is unconfirmed." : "",
  };
}
