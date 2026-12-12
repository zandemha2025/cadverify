"use client";

import Link from "next/link";
import { useEffect, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { R } from "../routes";
import { Badge, Empty, Problem, ScreenTitle, Waiting, Workspace } from "./components";
import { useRead } from "./data";
import { validHash, type Queue } from "./domain";
import "./usage-choice.css";

/** A completed check may predate the decision to control this file. Resolve
 * its exact record again on open and on returning from a different tab. */
export function PriceAccess({ hash, record, children }: { hash: string; record: string; children: ReactNode }) {
  const path = "/usages/record-access?" + new URLSearchParams({ mesh_hash: hash, record_id: record });
  const { data, error, loading, retry, revalidate } = useRead<{ available: boolean }>(path);
  useEffect(() => {
    function resume() {
      if (document.visibilityState === "visible") revalidate();
    }
    window.addEventListener("focus", resume);
    window.addEventListener("pageshow", resume);
    return () => {
      window.removeEventListener("focus", resume);
      window.removeEventListener("pageshow", resume);
    };
  }, [revalidate]);
  if (loading || error)
    return (
      <Workspace>
        {loading ? <Waiting label="Checking access to this price…" /> : <Problem error={error} retry={retry} />}
      </Workspace>
    );
  return data?.available === true ? children : <PartUses hash={hash} />;
}

// Controlled files deliberately have no unscoped answer. Ask for the
// caller's permitted uses without rendering any stale prices or cached CAD.
function Choices({ hash }: { hash: string }) {
  const valid = validHash(hash);
  const list = useRead<Queue>(valid ? "/usages?limit=20&mesh_hash=" + hash : null);
  if (list.loading) return <Waiting label="Checking access to this part…" />;
  if (list.error) return <Problem error={list.error} retry={list.retry} />;
  const rows = list.data?.items ?? [];
  if (!rows.length)
    return (
      <>
        <ScreenTitle
          title="Part not found"
          actions={
            <Link className="btn" href={R.parts}>
              Parts
            </Link>
          }
        />
        <Empty title="No record is available to this account">
          <p>Check the selected organization and your access to this part.</p>
          <Link href={R.check} className="btn ink sm">
            Check a part
          </Link>
        </Empty>
      </>
    );
  return (
    <>
      <ScreenTitle
        title="Choose a use"
        subtitle="This drawing has separate requirements and reviews for each use."
        actions={
          <Link className="btn" href={R.uses(hash)}>
            Open in work queue
          </Link>
        }
      />
      <p className="desk-note">
        <span>
          File <code>{hash.slice(0, 12)}</code> · {list.data!.count} {list.data!.count === 1 ? "use" : "uses"} within
          your access
        </span>
      </p>
      <nav className="desk-panel use-choices" aria-label="Uses of this part">
        {rows.map((row) => (
          <Link
            className="use-choice"
            key={row.id}
            href={R.uses(hash) + "&usage=" + encodeURIComponent(row.id)}
            prefetch={false}
          >
            <span>
              <b dir="auto">
                {row.design.part_number} · Rev {row.design.revision}
              </b>
              <small>
                {row.program} · <bdi>{row.site}</bdi>
              </small>
            </span>
            <span>
              <bdi>{row.duty}</bdi>
              <small>
                Occurrence <bdi>{row.occurrence}</bdi> · <bdi>{row.variant}</bdi>
              </small>
            </span>
            <span>
              {row.requirements.quantity?.toLocaleString("en-US") ?? "No quantity"}
              {row.requirements.quantity ? " per order" : ""}
              <small>Requirements v{row.version}</small>
            </span>
            <Badge status={row.status} />
            <ChevronRight size={17} aria-hidden />
          </Link>
        ))}
      </nav>
      {list.data!.count > rows.length && (
        <p>
          Showing the first {rows.length}. <Link href={R.uses(hash)}>Filter all permitted uses</Link>
        </p>
      )}
    </>
  );
}

export function PartUses({ hash }: { hash: string }) {
  return (
    <Workspace>
      <Choices hash={hash} />
    </Workspace>
  );
}
