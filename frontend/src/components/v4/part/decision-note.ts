export interface DecisionNoteDraft {
  recordId: string | null;
  text: string;
}

export function decisionNote(draft: DecisionNoteDraft | null, recordId: string | null, saved: string | null | undefined): string {
  return draft?.recordId === recordId ? draft.text : saved ?? "";
}

/** A save must not discard newer typing or another record's draft. */
export function savedDecisionNote(draft: DecisionNoteDraft | null, recordId: string | null, submitted: string): DecisionNoteDraft | null {
  return draft?.recordId === recordId && draft.text === submitted ? null : draft;
}
