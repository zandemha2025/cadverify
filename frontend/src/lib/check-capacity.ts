import { API_BASE } from "./api-base.ts";
import { cadChoiceIssue } from "./cad-choice.ts";
import { fileExt, isCompressedCad } from "./cad-file.ts";
import { CAD_MAX_BYTES, sizeText, STORED_CHECK_FROM_BYTES } from "./upload-limit.ts";
import { workspaceFetchRequired } from "./workspace-binding.ts";

type Format = "step" | "iges" | "stl" | "stl_ascii";
type Limits = Partial<Record<Format, number>>;

export type CheckDestination =
  | { kind: "web" | "worker" }
  | { kind: "hold"; message: string; retry: boolean };

function hold(reason: string, retry = true): CheckDestination {
  return { kind: "hold", message: reason + " No file was sent.", retry };
}

function bytes(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// Match the checker's binary STL test using only the local triangle count.
async function formatOf(file: File): Promise<Format> {
  const ext = fileExt(file.name);
  if (ext === "step" || ext === "stp") return "step";
  if (ext !== "stl") return "iges";
  if (file.size >= 84) {
    const header = await file.slice(80, 84).arrayBuffer();
    if (84 + new DataView(header).getUint32(0, true) * 50 === file.size) return "stl";
  }
  return "stl_ascii";
}

/** Match the local file to current limits. The GET carries only the purpose and workspace identity. */
export async function checkDestination(
  file: File,
  signal: AbortSignal,
  request = workspaceFetchRequired,
): Promise<CheckDestination> {
  const issue = cadChoiceIssue(file);
  if (issue) return hold(issue, false);
  const unavailable = "We couldn’t confirm the current file size limit. Try again in a moment.";
  try {
    const response = await request(API_BASE + "/uploads/capabilities?purpose=part", {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    });
    if (!response.ok) return hold(unavailable);
    const info = await response.json() as {
      purpose: string; available: boolean; max_size_bytes: number;
      check_limits?: { web: Limits; worker: Limits | null };
    };
    if (info?.purpose !== "part") return hold(unavailable);
    const archive = isCompressedCad(file.name);
    const format = archive ? null : await formatOf(file);
    const web = format && info.check_limits?.web?.[format];
    const webLimit = bytes(web) ? Math.min(web, STORED_CHECK_FROM_BYTES - 1) : 0;
    if (file.size <= webLimit) return { kind: "web" };

    if (info.available !== true) return hold("Large file and archive uploads are unavailable. Try a smaller, uncompressed file.");
    if (!bytes(info.max_size_bytes)) return hold(unavailable);
    const transfer = Math.min(CAD_MAX_BYTES, info.max_size_bytes);
    if (file.size > transfer) return hold(`This upload exceeds the ${sizeText(transfer)} transfer limit.`, false);
    // A ZIP or gzip stream has no reliable raw size or triangle count until unpacked.
    if (!format) return { kind: "worker" };
    const worker = info.check_limits?.worker?.[format];
    if (!bytes(worker)) return hold(unavailable);
    if (file.size <= worker) return { kind: "worker" };
    const label = format.startsWith("stl") ? "STL" : format.toUpperCase();
    const largest = Math.max(webLimit, worker);
    if (largest === 0) return hold(`The checker can’t process ${label} files right now.`);
    return hold(`This ${label} file is too large to check. The current limit is about ${sizeText(largest)}. Export a smaller part and try again.`, false);
  } catch {
    return hold(unavailable);
  }
}
