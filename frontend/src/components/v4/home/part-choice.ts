import { cadChoiceIssue } from "../../../lib/cad-choice.ts";
import { cadEntries, zipEntryNames } from "../many/catalog-zip.ts";

export type HomeChoice =
  | { kind: "ok"; name: string }
  | { kind: "bad"; text: string }
  | { kind: "many"; files: File[]; parts?: number };

export async function classifyFiles(files: File[]): Promise<HomeChoice> {
  if (files.length > 1) return { kind: "many", files };
  const file = files[0];
  const issue = cadChoiceIssue(file);
  if (issue) return { kind: "bad", text: issue };
  if (/\.zip$/i.test(file.name)) {
    // Read only the central directory. The worker validates and unpacks single files.
    const names = await zipEntryNames(file).catch(() => null);
    const count = names ? cadEntries(names).length : 0;
    if (count > 1) return { kind: "many", files, parts: count };
  }
  return { kind: "ok", name: file.name };
}
