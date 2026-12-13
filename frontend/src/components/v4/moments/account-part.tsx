"use client";

import { useEffect, useRef, useState } from "react";
import { CAD_ACCEPT } from "@/lib/cad-file";
import { fileIssue } from "@/lib/site/file-start";
import { takePendingFile } from "../pending-file";

// A reload can restore this history entry, but cannot restore the in-memory file.
// Never put a filename, account identifier or CAD bytes in history.
function reminder(enabled: boolean) {
  try {
    const state = { ...window.history.state };
    if (enabled) state.scChoosePartAgain = true;
    else delete state.scChoosePartAgain;
    window.history.replaceState(state, "");
  } catch {
    // A browser that blocks history changes can still sign in with the current file.
  }
}

export function useAccountPart(allowed = true) {
  const [part, setPart] = useState<File | null>(null);
  const [reselect, setReselect] = useState(false);
  const [issue, setIssue] = useState<string | null>(null);
  const handed = useRef(false);

  function choose(file: File) {
    const error = fileIssue([file]);
    setIssue(error);
    setReselect(!!error);
    if (error) return;
    setPart(file);
    reminder(true);
  }

  useEffect(() => {
    if (handed.current) return;
    handed.current = true;
    const file = takePendingFile();
    if (!allowed) return;
    if (file) choose(file);
    else if (window.history.state?.scChoosePartAgain === true) setReselect(true);
  }, [allowed]);

  function clear() {
    reminder(false);
    setPart(null);
    setReselect(false);
    setIssue(null);
  }
  return { part, reselect, issue, choose, clear };
}

type Props = ReturnType<typeof useAccountPart> & {
  busy: boolean;
  reset: () => Promise<boolean>;
  action: string;
};

export function AccountPart({ part, reselect, issue, choose, clear, busy, reset, action }: Props) {
  const picker = useRef<HTMLInputElement>(null);
  if (part) {
    return (
      <div className="heldrow ph-no-capture" data-private aria-live="polite">
        <span><b dir="auto">{part.name}</b> · {action}</span>
        <button className="btn ghost sm" type="button" disabled={busy} onClick={async () => {
          if (await reset()) clear();
        }}>Remove</button>
      </div>
    );
  }
  if (!reselect) return null;
  return (
    <div className="heldrow reselect ph-no-capture" data-private>
      <span role="status">Your selection cleared. Choose the part again or add it after you sign in.</span>
      {issue && <span role="alert">{issue}</span>}
      <input type="file" accept={CAD_ACCEPT} hidden ref={picker} onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) choose(file);
      }} />
      <button className="btn ghost sm" disabled={busy} type="button" onClick={() => picker.current?.click()}>
        Choose file again
      </button>
    </div>
  );
}
