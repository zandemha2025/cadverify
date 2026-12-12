import type { CostEstimate } from "@/lib/api";
import { useUnits } from "../units/use-units";
import { inText } from "../units/units";
import { methodName, opWord, plural } from "./model";
import { missingOperations } from "./operation-coverage";
import { hoursText } from "./resources";

export function CostCoverage({ rows, selected, quantity }: {
  rows: CostEstimate[];
  selected: CostEstimate | null;
  quantity: number;
}) {
  const { unit } = useUnits();
  const excluded = rows.filter((e) => e.quantity === quantity)
    .map((e) => ({ e, missing: missingOperations(e) }))
    .filter(({ missing }) => missing.length);
  const scope = selected?.operation_scope;
  const setup = scope?.setup;
  if (!scope && !excluded.length) return null;

  function time(key: "setup_hr" | "fai_hr" | "nre_hr") {
    const hours = setup?.[key];
    if (hours == null || !Number.isFinite(hours)) return "Not included";
    return hoursText(hours) + " · " + (scope?.sources?.[key] ?? "source unknown");
  }

  return (
    <section aria-label="Operation coverage" dir="auto" className="note" style={{ overflowWrap: "anywhere" }}>
      {scope && selected ? (
        <details>
          <summary style={{ cursor: "pointer", minHeight: 24 }}>
            <b>{methodName(selected.process)} · {setup ? plural(setup.count, "setup") : "Cost assumptions"}</b>
          </summary>
          <div style={{ display: "grid", gap: 5, marginTop: 5 }}>
            {setup ? (
              <>
                <span>The model assumes {plural(setup.count, "setup")} for {plural(quantity, "part")}. Confirm with the shop.</span>
                <span>Time per setup · {time("setup_hr")}</span>
                <span>First-article inspection per setup · {time("fai_hr")}</span>
                <span>Programming per order · {time("nre_hr")}</span>
              </>
            ) : null}
            <span>Included · {scope.required.map(opWord).join(", ")}</span>
            <span>Grade · <bdi>{scope.grade || "Not supplied"}</bdi> · {scope.sources?.grade ?? "source unknown"}</span>
            <span>Tolerance · {scope.tolerance_class || "Not supplied"} · {scope.sources?.tolerance_class ?? "source unknown"}</span>
            <span>Machine envelope · {scope.machine_envelope && scope.machine_envelope !== "missing"
              ? inText(scope.machine_envelope, unit) + " · " + (scope.sources?.machine_envelope ?? "source unknown")
              : "Not supplied"}</span>
            {scope.rate_sha256 ? (
              <span>Rate card · {scope.sources?.rate ?? "source unknown"} · SHA-256 <bdi dir="ltr">{scope.rate_sha256}</bdi></span>
            ) : null}
          </div>
        </details>
      ) : null}
      {excluded.length ? (
        <details>
          <summary style={{ cursor: "pointer", minHeight: 24 }}>
            <b>{plural(excluded.length, "route")} without a finished price</b>
          </summary>
          <div style={{ display: "grid", gap: 5, marginTop: 5 }}>
            {excluded.map(({ e, missing }, index) => (
              <span key={index}>
                {methodName(e.process)} · <bdi>{e.material}</bdi> · missing {missing.map(opWord).join(", ")}
              </span>
            ))}
            <span>Confirm the missing work and its cost for {plural(quantity, "part")} before comparing finished parts.</span>
          </div>
        </details>
      ) : null}
    </section>
  );
}
