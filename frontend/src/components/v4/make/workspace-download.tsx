"use client";

import * as React from "react";
import { saveBlob } from "../records/api";
import { workspaceFile } from "./workspace-file";

export function WorkspaceDownload({ url, filename, children }: { url: string; filename: string; children: React.ReactNode }) {
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  async function download() {
    setBusy(true);
    setFailed(false);
    try {
      const { blob, name } = await workspaceFile(url, filename);
      saveBlob(blob, name);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return <>
    <button type="button" className="btn sm" disabled={busy} onClick={download}>{busy ? "Downloading…" : children}</button>
    {failed && <span role="alert">The file didn’t download. Try again.</span>}
  </>;
}
