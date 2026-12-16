export type Kind = "stock" | "pairs";
export type Separator = "comma" | "semicolon" | "tab";
export type Format = "plain" | "period" | "comma";
export type Columns = {
  headers: string[];
  mapping: Record<string, string>;
  records: number;
  blank_rows: number;
};
export type Policy = {
  kind: Kind;
  delimiter: Separator;
  header: number;
  numbers: Format;
  sample: boolean;
  mapping: Record<string, string>;
  label: string;
  as_of: string;
  previous: string | null;
  previous_sha256: string | null;
  single_site: string | null;
  reservations_excluded: boolean;
  unit_confirmed: boolean;
  capacity: number | null;
  assumed_yield: number | null;
};
type Entry = {
  line: number;
  fields: Record<string, string>;
  values: Record<string, string | number>;
  row_sha256: string;
  reason: string | null;
  result: { available?: number; gap?: number; starts?: number } | null;
};
export type Sheet = {
  id: string;
  training?: boolean;
  created_at: string;
  actor: number;
  next_id: string | null;
  evidence_sha256: string;
  evidence: {
    policy: Policy;
    version: number;
    file_sha256: string;
    ignored: string[];
    blank_rows: number;
    summary: {
      required_pairs?: number;
      starts?: number;
      short_starts?: number | null;
      short_lines?: number;
      excess_reservations?: number;
    } | null;
    rows: Entry[];
  };
};

export const stock = {
  item: "Part number",
  site: "Site",
  on_hand: "Pieces on hand",
  reserved: "Reserved pieces",
  demand: "Additional demand",
  unit: "Unit",
};
export const pairs = {
  item: "Style",
  site: "Site",
  size: "Size",
  demand: "Usable pairs",
  yield_percent: "Expected yield (%)",
  unit: "Unit",
};

export const templates: Record<Kind, string> = {
  stock: "Part number,Site,On hand,Reserved,Demand,Unit\r\n",
  pairs: "Style,Site,Size,Good pairs,Yield %,Unit\r\n",
};

export function isPracticeWorksheet(sheet: Sheet | null) {
  return Boolean(sheet?.training || sheet?.evidence.policy.sample);
}

export function separator(text: string): Separator {
  const first = text.slice(0, 5000).split(/\r?\n/).slice(0, 20);
  const count = (c: string) => first.reduce((n, line) => n + line.split(c).length - 1, 0);
  if (count("\t") > Math.max(count(","), count(";"))) return "tab";
  return count(";") > count(",") ? "semicolon" : "comma";
}
