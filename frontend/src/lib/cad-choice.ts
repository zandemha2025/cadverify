import { isUploadableCad } from "./cad-file.ts";
import { overCadLimit, overCadLimitText } from "./upload-limit.ts";

/** Reject unreadable choices before reading a zip, hashing a file or starting a check. */
export function cadChoiceIssue(file: Pick<File, "name" | "size">): string | null {
  if (!isUploadableCad(file.name)) return "Choose a STEP, STL or IGES file. You can export one from your design software.";
  if (file.size === 0) return "This file is empty. Export the part again and choose the new file.";
  if (overCadLimit(file.size)) return overCadLimitText(file.size) + ".";
  return null;
}
