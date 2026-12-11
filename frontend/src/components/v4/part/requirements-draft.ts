/** Drafts are plain text, booleans and ordered selections. A save response must not erase newer typing. */
export function reconcileSavedDraft<T>(current: T, previous: T, saved: T, submitted?: T): T {
  const value = JSON.stringify(current);
  return value === JSON.stringify(submitted === undefined ? previous : submitted) ? saved : current;
}
