import { useState } from "react";
import { titleCase, type Requirements } from "./domain";

export function displayValue(value: unknown): string {
  if (value == null || value === "") return "Unknown";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.length ? value.map(displayValue).join(" · ") : "None";
  if (typeof value === "object")
    return (
      Object.entries(value)
        .map(([k, v]) => titleCase(k) + " " + displayValue(v))
        .join(" · ") || "None"
    );
  return String(value);
}

/** Keep unpriced fields and unknown reasons visible, including in a prior revision. */
export function Facts({ values }: { values: object }) {
  return (
    <dl className="desk-facts">
      {Object.entries(values).map(([key, v]) => (
        <div key={key}>
          <dt>{titleCase(key)}</dt>
          <dd dir="auto">{displayValue(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Difference({ before, after }: { before: Requirements; after: Requirements }) {
  const keys = Array.from(new Set([...Object.keys(before), ...Object.keys(after)])) as (keyof Requirements)[];
  const changed = keys.filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  if (!changed.length) return <p>No requirement differs from the current version.</p>;
  return (
    <dl className="desk-facts">
      {changed.map((k) => (
        <div key={k}>
          <dt>{titleCase(k)}</dt>
          <dd>
            <span className="desk-old">{displayValue(before[k])}</span> → <b>{displayValue(after[k])}</b>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function SourceData({ value, label = "Recorded inputs" }: { value: unknown; label?: string }) {
  const [open, show] = useState(false);
  return (
    <details className="desk-fold" onToggle={(e) => show(e.currentTarget.open)}>
      <summary>{label}</summary>
      {open && <pre dir="ltr">{JSON.stringify(value, null, 2)}</pre>}
    </details>
  );
}
