/** One choice in memory for the next visit to the check page. */
type PartChoice = { file: File; intent: "review" | "check" };
let pending: PartChoice | { url: string } | null = null;

export function setPendingFile(file: File, intent: PartChoice["intent"]): void {
  // A single CAD part in a ZIP can be packed alongside unrelated files.
  pending = { file, intent: /\.zip$/i.test(file.name) ? "review" : intent };
}

export function takePendingFile(): PartChoice | null {
  if (!pending || !("file" in pending)) return null;
  const choice = pending;
  pending = null;
  return choice;
}

export function setPendingLink(url: string): void {
  pending = { url };
}

export function takePendingLink(): string | null {
  if (!pending || !("url" in pending)) return null;
  const { url } = pending;
  pending = null;
  return url;
}

export const CAD_ACCEPT = ".step,.stp,.stl,.iges,.igs";
