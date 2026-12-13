export const labels = {
  sap: "SAP",
  windchill: "Windchill",
  teamcenter: "Teamcenter",
  mes: "MES",
  sourcing: "Sourcing",
  quality: "Quality",
} as const;

export type Source = keyof typeof labels;
type Format = "csv" | "json";
export type Sample = {
  source: Source;
  schema_version: 1;
  as_of: string;
  cursor: string;
  complete: boolean;
  expected_rows: number;
  format: Format;
  content: string;
  allowed_sites: string[];
};
export type Draft = Omit<Sample, "allowed_sites" | "expected_rows"> & {
  expected_rows: string;
  sites: string;
  freshness: string;
  mapping: string;
  version: string;
  quantities: string;
  currencies: string;
  catalog: string;
  fileName: string;
  training: boolean;
};
type Pairs = Record<string, string>;
type Settings = {
  format: Format;
  expected_rows: number;
  allowed_sites: string[];
  freshness_hours: number;
  mapping: Pairs;
  mapping_version: string;
  quantity_totals: Pairs;
  currency_totals: Pairs;
  catalog_revision: string | null;
};
export type Batch = {
  id: string;
  training: boolean;
  source: Source;
  as_of: string;
  cursor: string;
  created_at: string;
  complete: boolean;
  status: "ready" | "blocked" | "published" | "restored";
  fresh: boolean;
  publishable: boolean;
  active: boolean;
  counts: { accepted: number; received: number; unchanged: number; rejected: number; duplicates: number };
  issues: string[];
  digest: string;
  file_sha256: string;
  snapshot_hash: string | null;
  published_at: string | null;
  last_complete: string | null;
  totals_by_currency_unit: {
    kind: string;
    currency: string;
    unit: string;
    quantity: string;
    amount: string | null;
  }[];
};
type Status = "proposed" | "reviewed" | "rejected" | "uncertain" | "applied";
export type Exercise = {
  proposals: { id: string; status: Status; ticket: string }[];
  external_writes: 0;
  can_propose: boolean;
};
export type Change = {
  id: string;
  status: Status;
  signature: string;
  readback?: string | null;
  statement: {
    ticket: string;
    key: string;
    old: string;
    new: string;
    actor: number;
    reviewer: number | null;
    revision: string;
    reason?: string;
    prior_change: string | null;
    source_sha256?: string;
    snapshot_hash: string;
    command_id: string;
  };
};
export type Snapshot = Batch & {
  actor: number;
  settings: Settings;
  independent_quality_review: boolean;
  staged_sha256?: string;
  linked_usages?: number;
  lineage?: Record<
    string,
    {
      linked_rows: number;
      dependency_rows: number;
      snapshot_hash: string;
      valid_from: string | null;
      valid_until: string | null;
    }
  >;
  can_restore: boolean;
  simulation: Exercise | null;
  summary: Record<string, unknown>;
  rejects: { row: number; key: string | null; reason: string }[];
};
export type Line = {
  row: number;
  key: string | null;
  revision: string | null;
  status: "rejected" | "accepted" | "unchanged" | "duplicate";
  reason: string | null;
  normalized: Record<string, string>;
  original_unit?: string | null;
  digest: string | null;
  received_at: string;
};

export function blank(source: Source = "sap"): Draft {
  return {
    source,
    schema_version: 1,
    as_of: "",
    cursor: "",
    complete: false,
    expected_rows: "",
    format: "csv",
    content: "",
    sites: "",
    freshness: "168",
    mapping: "",
    version: "v1",
    quantities: "",
    currencies: "",
    catalog: "",
    fileName: "",
    training: false,
  };
}
export function practice({ allowed_sites, expected_rows, ...sample }: Sample): Draft {
  return {
    ...blank(),
    ...sample,
    expected_rows: String(expected_rows),
    sites: allowed_sites.join("\n"),
    training: true,
  };
}
const lines = (value: string) =>
  value
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
function entries(list: string, section: string) {
  const result = new Map<string, string>();
  for (const line of lines(list)) {
    const parts = line.split("=").map((s) => s.trim());
    if (parts.length !== 2 || !parts[0] || !parts[1])
      throw new Error(section + " needs one name=value pair per line.");
    if (result.has(parts[0])) throw new Error(section + " contains a repeated name. Provide each value once.");
    result.set(parts[0], parts[1]);
  }
  return Object.fromEntries(result);
}

export function isPracticeColumn(title: string) {
  return title.trim().toLowerCase().replace(/[ _-]+/g, " ") === "scalecad practice only";
}

export function practiceContent(content: string, header?: number) {
  // Source exports can also contain JSON. Worksheets have a selected header line.
  if (header === undefined && content.includes("ScaleCAD practice only")) return true;
  const line = header ?? 1;
  if (!Number.isInteger(line) || line < 1 || line > 25) return false;
  const titles = content.split(/\r\n?|\n/, line)[line - 1];
  if (!titles) return false;
  for (const cell of titles.split(/[,;\t]/, 80)) {
    const title = cell.trim();
    // Leave quoted separators to the server's CSV reader and check its returned headers.
    if (title.startsWith('"') !== title.endsWith('"')) return false;
    if (isPracticeColumn(title.startsWith('"') ? title.slice(1, -1) : title)) return true;
  }
  return false;
}

export function preview(draft: Draft) {
  const { source, schema_version, as_of, cursor, complete, format, content } = draft;
  if (!/T.*(Z|[+-]\d\d:\d\d)$/.test(as_of) || !Number.isFinite(Date.parse(as_of)))
    throw new Error("Enter the export date and time with a UTC offset, such as 2026-01-12T09:30:00+03:00.");
  if (!cursor.trim() || !draft.version.trim()) throw new Error("Enter the export cursor and mapping version.");
  if (new TextEncoder().encode(content).length > 8_000_000 || content.includes("\0"))
    throw new Error("Choose a UTF-8 file up to 8 MB without null bytes.");
  const allowed_sites = lines(draft.sites);
  if (new Set(allowed_sites).size !== allowed_sites.length) throw new Error("List each approved facility once.");
  return {
    source,
    schema_version,
    ...(draft.training || practiceContent(content) ? { training: true } : {}),
    as_of,
    cursor,
    complete,
    format,
    content,
    allowed_sites,
    expected_rows: Number(draft.expected_rows),
    freshness_hours: Number(draft.freshness),
    mapping_version: draft.version,
    mapping: entries(draft.mapping, "Column mapping"),
    quantity_totals: entries(draft.quantities, "Quantity totals"),
    currency_totals: entries(draft.currencies, "Currency totals"),
    catalog_revision: source === "sap" && draft.catalog ? draft.catalog : null,
  };
}
export async function readContents(file: Blob) {
  if (!file.size || file.size > 8_000_000) throw new Error("Choose a nonempty file up to 8 MB.");
  // Keep the exact preamble and line endings for the batch digest until an explicit edit.
  const bytes = await file.arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error("Unable to read UTF-8. Export a CSV or JSON file using UTF-8 encoding.");
  }
}
export function batchState(b: Batch) {
  if (b.status === "blocked") return "blocked";
  if (b.active) return b.fresh ? "current" : "out of date";
  if (b.status === "restored") return "rolled back";
  if (b.status === "published") return "historical";
  if (!b.fresh) return "out of date";
  return b.publishable ? "ready for review" : "superseded";
}
export function pageCount(counts: Batch["counts"], status: string) {
  switch (status) {
    case "duplicate":
      return counts.duplicates;
    case "unchanged":
      return counts.unchanged - counts.duplicates;
    case "accepted":
      return counts.accepted;
    case "rejected":
      return counts.rejected;
    default:
      return counts.received;
  }
}

export function resultUnknown(status?: number) {
  return status === 0 || status === 408 || (status !== undefined && status >= 500);
}
