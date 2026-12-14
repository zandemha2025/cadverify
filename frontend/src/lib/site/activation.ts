type Check = {
  status: string;
  sample: boolean;
  costRetrying?: boolean;
  result: {
    validation: object | null;
    validationError: string | null;
    costError: string | null;
    cost: { saved?: { id: string } } | null;
  } | null;
};

export function savedAnswer({ status, sample, result, costRetrying }: Check) {
  if (sample || status !== "done" || costRetrying || !result?.validation || result.validationError || result.costError) return null;
  const receipt = result.cost?.saved;
  return receipt?.id ? receipt : null;
}

/** A deliberate open needs focus on a saved answer. Deduplicate in memory without sending its ID. */
export function openedSavedResult(send: (event: "saved_part_result_opened") => void) {
  const opened = new WeakSet<object>();
  return (check: Check) => {
    const receipt = savedAnswer(check);
    if (!receipt || opened.has(receipt)) return;
    opened.add(receipt);
    send("saved_part_result_opened");
  };
}

type Send = (event: "saved_part_result_ready" | "check_failed", fields?: { tool: string; error_code: string }) => void;

/** Validation has separate reporting. Only a new price response or retry can change this outcome. */
export function reportDirectResult(before: Check, after: Check, send: Send) {
  if (after.sample || after.costRetrying || before.result === after.result || !after.result?.validation ||
      after.result.validationError || (after.status !== "done" && after.status !== "stopped")) return;
  const receipt = savedAnswer(after);
  if (!receipt) send("check_failed", { tool: "cost", error_code: "estimate_unavailable" });
  else if (receipt !== savedAnswer(before)) send("saved_part_result_ready");
}

type Job = {
  phase: string;
  file: object | null;
  link: object | null;
  checkId: string | null;
  answer?: { priceHref: string | null; analysisHref: string | null };
  failure: { unconfirmed?: boolean } | null;
};

/** Only a confirmed job from this tab can explain what happened after signup. */
export function reportWorkerResult(before: Job, after: Job, send: Send) {
  if (!after.checkId || (!after.file && !after.link) || after.failure?.unconfirmed ||
      before.phase === after.phase || (after.phase !== "done" && after.phase !== "failed")) return;
  if (after.phase === "done" && after.answer?.priceHref && after.answer.analysisHref) send("saved_part_result_ready");
  else send("check_failed", { tool: "verification", error_code: "worker_result_unavailable" });
}
