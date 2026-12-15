import type { FieldKey, Mapping } from "./api.ts";

export const bases = {
  cost: [
    { key: "cost_each", label: "Per part" },
    { key: "cost_per_100", label: "Per 100" },
    { key: "cost_total", label: "Whole quantity" },
  ],
  time: [
    { key: "machine_hours", label: "Per part" },
    { key: "machine_hours_total", label: "Whole quantity" },
  ],
} as const;

export const timeUnits = [
  { unit: "h", label: "Hours" },
  { unit: "min", label: "Minutes" },
  { unit: "s", label: "Seconds" },
] as const;

export function mappedColumns(m: Mapping, kind: keyof typeof bases) {
  return bases[kind].flatMap(({ key }) => {
    const column = m.columns[key];
    return column == null ? [] : [{ key, column }];
  });
}

export function setCol(m: Mapping, key: FieldKey, value: string | number): Mapping {
  const columns = { ...m.columns };
  for (const group of Object.values(bases)) {
    if (group.some((b) => b.key === key)) {
      for (const basis of group) delete columns[basis.key];
    }
  }
  if (value === "") delete columns[key];
  else {
    const i = Number(value);
    for (const k of Object.keys(columns) as FieldKey[]) if (columns[k] === i) delete columns[k];
    columns[key] = i;
  }
  return { ...m, columns };
}
