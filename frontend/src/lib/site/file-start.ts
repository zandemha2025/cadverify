import { isSupportedCad } from "../cad-file.ts";
import { CAD_MAX_BYTES, FORM_MAX_BYTES, FORM_MAX_MB } from "../upload-limit.ts";

export function fileIssue(files: ArrayLike<Pick<File, "name" | "size">>, signedIn = false): string | null {
  if (files.length !== 1) return "Choose one file at a time.";
  const file = files[0];
  if (!file.size) return "This file is empty. Save your part again and choose the new file.";
  if (!isSupportedCad(file.name)) return "Choose a STEP, STL or IGES file. You can export one from your CAD program.";
  if (file.size > CAD_MAX_BYTES) return "Choose a file of 2 GB or less.";
  if (file.size > FORM_MAX_BYTES && signedIn) return "Choose files over 100 MB from your workspace.";
  if (file.size > FORM_MAX_BYTES) return `This file is over ${FORM_MAX_MB} MB. Sign in first to check larger files.`;
  return null;
}

export function startStep(signedIn: boolean, passwordSignup: boolean, magicLink: boolean) {
  if (signedIn) return "check";
  if (passwordSignup) return "create";
  return magicLink ? "email" : "managed";
}
