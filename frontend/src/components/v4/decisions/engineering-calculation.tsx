"use client";

import type { ViewerHighlight } from "../part/viewer";
import { useShell } from "../shell";
import { stamp, type Design } from "./domain";
import { DownloadFile } from "./components";
import { SourceData } from "./facts";

export type Inspection = {
  path: string;
  usage: string;
  version: number;
  caption: string;
  highlight: ViewerHighlight;
};
export type Rule = {
  axis: "X" | "Y" | "Z";
  limit: string;
  unit: "mm" | "inch";
  uncertainty: string;
  reference: string;
};
type Body = {
  id: string;
  bounds_mm: [string[], string[]];
  span_mm: string;
  uncertainty_mm: string;
  limit_mm: string;
  difference_mm: string;
  outcome: "exceeds" | "uncertain" | "below";
  faces: number[];
  region: [number, number, number];
};
export type Check = {
  id: string;
  current: boolean;
  sequence: number;
  created_at: string;
  sha256: string;
  replayed: boolean;
  snapshot: {
    rule: Rule;
    usage_id: string;
    version: number;
    mesh_hash: string;
    design: Design;
    duty: string;
    environment: Record<string, unknown>;
    format: string;
    engine: string;
    actor: number;
    verdict: Body["outcome"] | "unsupported";
    bodies: Body[];
    reason: string | null;
    limitations: string;
  };
};

const findings = {
  exceeds: "Exceeds the declared limit",
  uncertain: "Uncertainty touches the limit",
  below: "Below the declared limit · unreviewed",
  unsupported: "Unsupported geometry",
};

export function Caption({ check }: { check: Check }) {
  const x = check.snapshot;
  return (
    <>
      Rev {x.design.revision} · v{x.version} · Check {check.sequence} ·{" "}
      {check.current ? "Current" : "Superseded or inactive"}
    </>
  );
}

export function Calculation({ check, inspect }: { check: Check; inspect?: (item: Inspection) => void }) {
  const { uploadAccess } = useShell();
  const controlled = uploadAccess === "controlled";
  const x = check.snapshot;
  const { rule } = x;
  const axis = "XYZ".indexOf(rule.axis);
  const medium = x.environment.medium;
  const failed = x.verdict !== "unsupported" && !check.replayed;
  return (
    <>
      <h3>
        <Caption check={check} />
      </h3>
      <p>
        {stamp(check.created_at)} · Member {x.actor} · Engine {x.engine}
      </p>
      <p dir="auto">
        {x.duty}
        {typeof medium === "string" && " · " + medium} · {x.format.slice(1).toUpperCase()} · Drawing in{" "}
        {x.design.units}
      </p>
      <p className={x.verdict === "below" && !failed ? "desk-note" : "desk-warning"}>
        {failed ? "Arithmetic replay failed. Recheck before using these measurements." : findings[x.verdict]}
        {x.reason && " · " + x.reason}
      </p>
      <p>
        <strong>
          {rule.axis} span ≤ {rule.limit} {rule.unit}
        </strong>{" "}
        · Declared uncertainty ±{rule.uncertainty} {rule.unit}
        <br />
        Source · <bdi>{rule.reference}</bdi>
      </p>
      {!failed &&
        x.bodies.map((b, i) => {
          const title = "Body " + (i + 1);
          const caption = title + " · " + rule.axis + " span " + b.span_mm + " mm";
          return (
            <div className="desk-source" key={b.id}>
              <strong>{caption}</strong>
              <p>
                {findings[b.outcome]} · Limit {b.limit_mm} mm · Difference {b.difference_mm} mm
              </p>
              <p dir="ltr">
                {Number(b.bounds_mm[1][axis])} − ({Number(b.bounds_mm[0][axis])}) = {b.span_mm} mm ±{" "}
                {b.uncertainty_mm} mm
              </p>
              {!controlled && inspect && check.current && (
                <button
                  className="btn sm"
                  type="button"
                  onClick={() =>
                    inspect({
                      usage: x.usage_id,
                      version: x.version,
                      path: "/engineering/" + x.usage_id + "/checks/" + check.id + "/bodies/" + b.id + ".glb",
                      caption: caption + " · Limit " + b.limit_mm + " mm",
                      highlight: {
                        faces: b.faces,
                        region: b.region,
                        color: b.outcome === "exceeds" ? "#d6481d" : "#b57700",
                        label: String(i + 1),
                        kindClass: "warn",
                      },
                    })
                  }
                >
                  Isolate body {i + 1}
                </button>
              )}
            </div>
          );
        })}
      {check.replayed && (
        <p>
          Arithmetic reproduced from the saved bounds. Subtract the minimum coordinate from the maximum. The entire
          uncertainty interval must exceed the limit to flag an exception. One inch equals 25.4 mm.
        </p>
      )}
      <p>{x.limitations}</p>
      <p>
        Calculation SHA-256 <code>{check.sha256}</code>
      </p>
      <SourceData label="Frozen inputs and body coordinates" value={x} />
      {!controlled && (
        <div className="desk-actions">
          <DownloadFile
            label="Save calculation JSON"
            path={"/engineering/" + x.usage_id + "/checks/" + check.id + "/calculation.json"}
          />
        </div>
      )}
    </>
  );
}
