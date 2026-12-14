/** The first answer belongs to the open check. Reuse its view during a re-check
 * until a different saved record is confirmed for this same file. */
export type RecordView = { id: string; key?: string };

export function recordView(previous: RecordView | null, id: string | null): RecordView | null {
  if (!id || previous?.id === id) return previous;
  return previous ? { id, key: id } : { id };
}
