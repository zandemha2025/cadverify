/** A result qualifies only after the user opens it and the answer receives focus.
 * Count a saved response once per in-memory result without collecting its ID. */
type Check = {
  status: string;
  sample: boolean;
  result: {
    validation: object | null;
    validationError: string | null;
    costError: string | null;
    cost: { saved?: { id: string } } | null;
  } | null;
};

export function openedSavedResult(send: (event: "saved_part_result_opened") => void) {
  const opened = new WeakSet<object>();
  return ({ status, sample, result }: Check) => {
    const receipt = result?.cost?.saved;
    if (sample || status !== "done" || !result?.validation || result.validationError || result.costError ||
        !receipt?.id || opened.has(receipt)) return;
    opened.add(receipt);
    send("saved_part_result_opened");
  };
}
