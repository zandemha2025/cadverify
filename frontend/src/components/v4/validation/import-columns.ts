import type { FieldKey, Mapping } from "./api.ts";

export const costBases = [
  { key: "cost_each", label: "Per part" },
  { key: "cost_per_100", label: "Per 100" },
  { key: "cost_total", label: "Whole quantity" },
] as const;

export function mappedCosts(m: Mapping) {
  return costBases.map(({ key }) => key).filter((key) => m.columns[key] != null);
}

export function setCol(m: Mapping, key: FieldKey, value: string | number): Mapping {
  const columns = { ...m.columns };
  if (costBases.some((basis) => basis.key === key)) {
    for (const basis of costBases) delete columns[basis.key];
  } else if (key === "machine_hours" || key === "machine_hours_total") {
    delete columns.machine_hours;
    delete columns.machine_hours_total;
  }
  if (value === "") delete columns[key];
  else {
    const i = Number(value);
    for (const k of Object.keys(columns) as FieldKey[]) if (columns[k] === i) delete columns[k];
    columns[key] = i;
  }
  return { ...m, columns };
}
