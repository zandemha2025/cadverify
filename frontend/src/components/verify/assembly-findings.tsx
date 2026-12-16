import type { AssemblyFinding, AssemblyRouteReview, PartAnalysis } from "@/lib/verify/assembly";
import { routeVerdict, selectedEstimate } from "@/lib/verify/assembly-review";
import { procLabel } from "@/lib/verify/tokens";
import styles from "./assembly-findings.module.css";

const exclusions: Record<string, string> = {
  dfm: "manufacturability check incomplete or failed",
  specification: "outside specification",
  environment: "outside operating conditions",
  quantity: "different lot",
  duplicate: "conflicting estimates for the same process",
  grade: "grade missing or inconsistent",
  rate_card: "rate card unavailable",
  price: "price unavailable",
  material: "different material",
  operation_scope: "operation list incomplete",
  finish_machining: "finish machining omitted",
  unspecified: "scope incomplete",
};

function Finding({ item }: { item: AssemblyFinding }) {
  const unit = item.measurement_unit ? " " + item.measurement_unit : "";
  const citation = item.citation;
  const ref = [citation?.standard, citation?.clause, citation?.rule_id, citation?.text].filter(Boolean).join(" · ");
  const values = [
    item.measured_value != null && `Measured ${item.measured_value}${unit}`,
    item.required_value != null && `Required ${item.required_value}${unit}`,
  ].filter(Boolean);
  return (
    <li>
      <strong>{item.message}</strong>
      {values.length > 0 && <p>{values.join(" · ")}</p>}
      {item.fix_suggestion && item.fix_suggestion !== item.message && <p>{item.fix_suggestion}</p>}
      <small>{item.code}{ref && " · " + ref}</small>
    </li>
  );
}

function Basis({ review }: { review: AssemblyRouteReview }) {
  const source = (key: string) => review.sources?.[key] ?? "source unknown";
  return (
    <details>
      <summary>What this estimate includes</summary>
      <dl>
        <dt>Grade</dt>
        <dd>{review.grade ?? "Unknown"} · {source("grade")}</dd>
        <dt>Tolerance</dt>
        <dd>{review.tolerance_class ?? "Unknown"} · {source("tolerance_class")}</dd>
        <dt>Machine envelope</dt>
        <dd>{review.machine_envelope ?? "Unknown"} · {source("machine_envelope")}</dd>
        <dt>Operations</dt>
        <dd>{review.included?.map((name) => name.replaceAll("_", " ")).join(", ") || "Scope unavailable"}</dd>
        <dt>Rate card</dt>
        <dd>{source("rate")}{review.rate_sha256 && <code>SHA-256 {review.rate_sha256}</code>}</dd>
      </dl>
      <p>Check the grade, drawing tolerances and machine setup before requesting a quote.</p>
    </details>
  );
}

export function AssemblyFindings({ part }: { part: PartAnalysis }) {
  const cost = part.should_cost;
  if (part.error || cost?.status === "GEOMETRY_INVALID") return null;
  const route = selectedEstimate(part);
  const review = route && cost?.route_review;
  const verdict = routeVerdict(part);
  const excluded = part.cots?.is_cots ? [] : cost?.withheld_routes ?? [];
  const findings = review ?? part.dfm_summary;
  const visible = findings?.top_issues ?? [];
  if (!route && !visible.length && !excluded.length) return null;
  return (
    <section className={styles.review} aria-label={route ? "Process review" : "Geometry findings"}>
      <header>
        <b>{route ? procLabel(route.process) : "Geometry findings"}</b>
        {verdict === "pass" && <span className={styles.clear}>Process checks passed</span>}
        {verdict === "issues" && <span className={styles.warning}>Review required</span>}
      </header>
      {route && !review && <p>The stored estimate lacks process findings. Recheck the part before relying on this route.</p>}
      {visible.length > 0 && <ul>{visible.map((item, i) => <Finding key={item.code + i} item={item} />)}</ul>}
      {findings && findings.issue_count > visible.length && <p>Showing {visible.length} of {findings.issue_count} findings.</p>}
      {review && <Basis review={review} />}
      {excluded.length > 0 && (
        <details>
          <summary>Excluded routes ({excluded.length})</summary>
          <ul>
            {excluded.map(({ process, reasons }, i) => (
              <li key={process + i}>
                <strong>{procLabel(process)}</strong>
                <p>{reasons.map((name) => exclusions[name] ?? "Missing " + name.replaceAll("_", " ")).join(" · ")}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
