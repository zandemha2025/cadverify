"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useShell } from "../shell";
import { batchEntryNote, canStartBatch, catalogAccess, type CatalogAccess } from "./catalog-model";
import { NEW_RUN_HREF } from "./catalog-routes";
import { setPendingBatch } from "./pending-batch";
import { listBatches } from "@/lib/api/batch";
import { lastRunLine } from "./batch-model";
import { R } from "../routes";

export { batchEntryNote };

export function useBatchAccess(): CatalogAccess {
  const { usage } = useShell();
  return React.useMemo(() => (usage ? catalogAccess(usage) : { kind: "loading" as const }), [usage]);
}

/** Hands dropped files to a new catalog run and opens it. */
export function useHandOffBatch(): (files: File[]) => void {
  const router = useRouter();
  return React.useCallback(
    (files: File[]) => {
      setPendingBatch(files);
      router.push(NEW_RUN_HREF);
    },
    [router],
  );
}

/** The newest catalog run of the organization, for a way back to its answer from Home. */
export function useLastRun(): { id: string; name: string; line: string } | null {
  const [run, setRun] = React.useState<{ id: string; name: string; line: string } | null>(null);
  React.useEffect(() => {
    let live = true;
    listBatches({ limit: 20 }).then(
      (r) => {
        const b = r.batches.find((x) => x.job_type === "catalog");
        // The run page's own counts: "Stopped · 28 of 298 checked · 270 not checked" (op-24).
        if (live && b) setRun({ id: b.batch_ulid, name: b.name || "Catalog run", line: lastRunLine(b) });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  return run;
}

/** A row link in a list of ways to start (Home's "Start" and "Check another part" lists), with the way back to the last run. */
export function BatchEntryRow() {
  const a = useBatchAccess();
  const last = useLastRun();
  const mayStart = canStartBatch(a);
  return (
    <>
      {last ? (
        <Link href={R.batch(last.id)}>
          <span>
            Your catalog run: {last.name}
            <small>{last.line}</small>
          </span>
          <i aria-hidden="true">→</i>
        </Link>
      ) : null}
      <Link href={mayStart ? NEW_RUN_HREF : a.kind === "personal" ? "/pilot" : R.many}>
        <span>
          {mayStart ? "Check a batch of parts" : a.kind === "personal" ? "Plan a batch pilot" : "Batch access"}<small>{batchEntryNote(a)}</small>
        </span>
        <i aria-hidden="true">→</i>
      </Link>
    </>
  );
}

/** A button next to the single-part start, with its note. */
export function BatchEntryButton({ className = "btn" }: { className?: string }) {
  const access = useBatchAccess();
  if (!canStartBatch(access)) return null;
  return (
    <Link className={className} href={NEW_RUN_HREF}>
      Check a batch of parts
    </Link>
  );
}

export { NEW_RUN_HREF };
