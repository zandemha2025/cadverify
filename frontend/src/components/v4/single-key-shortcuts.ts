const KEY = "scalecad.singleKeyShortcuts";

export function readSingleKeyShortcuts(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function writeSingleKeyShortcuts(enabled: boolean): void {
  try {
    localStorage.setItem(KEY, enabled ? "1" : "0");
  } catch {
    // The current tab still honors the choice when browser storage is unavailable.
  }
}
