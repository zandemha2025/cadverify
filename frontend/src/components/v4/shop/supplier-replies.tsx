"use client";

import * as React from "react";
import Link from "next/link";
import { listGroundTruth, type GroundTruthRecord } from "@/lib/verify/calibration-api";
import { R } from "../routes";
import { Content, Loading, PageHead, Panel } from "../ui";
import { loggedUnitCost, replyPartLabel, supplierReplies } from "./actuals-derive";
import { ShopWorld } from "./common";
import { longDate, procName } from "./shop-derive";

const PAGE_SIZE = 25;

export function SupplierRepliesScreen() {
  const [rows, setRows] = React.useState<GroundTruthRecord[] | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  const searchRef = React.useRef<HTMLInputElement>(null);
  const firstNewReply = React.useRef<HTMLElement>(null);
  const [query, setQuery] = React.useState("");
  const [limit, setLimit] = React.useState(PAGE_SIZE);

  React.useEffect(() => {
    let active = true;
    listGroundTruth().then(
      ({ records }) => { if (active) setRows(records); },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, [attempt]);

  React.useEffect(() => {
    if (limit > PAGE_SIZE) firstNewReply.current?.focus();
  }, [limit]);

  const replies = React.useMemo(() => supplierReplies(rows ?? [], query), [rows, query]);
  const visible = replies.slice(0, limit);
  const filter = (value: string) => {
    setQuery(value);
    setLimit(PAGE_SIZE);
  };

  return (
    <ShopWorld label="Supplier replies">
      <PageHead
        wide
        title="Supplier replies"
        actions={<Link className="btn sm" href={R.actuals}>All actual costs</Link>}
      />
      <Content full>
        <Panel id="supplier-replies" title="Unverified quotes">
          <div className="supplier-replies" data-private="">
            <p>Anyone with the part link can reply. These prices stay out of calibration.</p>
            {failed ? (
              <div role="alert">
                <p>We couldn’t load replies for this workspace.</p>
                <button type="button" className="btn sm" onClick={() => { setFailed(false); setAttempt((n) => n + 1); }}>
                  Try again
                </button>
              </div>
            ) : !rows ? (
              <Loading rows={2} label="Loading supplier replies" />
            ) : (
              <>
                <label className="field">
                  <span>Find a shop, part or quantity</span>
                  <input ref={searchRef} type="search" autoComplete="off" value={query} onChange={(event) => filter(event.target.value)} />
                </label>
                <p role="status" className="fh">
                  {replies.length ? `Showing ${visible.length} of ${replies.length} · Newest first`
                    : query.trim() ? "No matching replies." : "No supplier replies yet. Prices sent through your part links will appear here."}
                </p>
                {query && <button className="btn sm" type="button" onClick={() => { filter(""); searchRef.current?.focus(); }}>Clear search</button>}
                {visible.map((row, index) => (
                  <article key={row.id}>
                    <div>
                      <h3><bdi>{row.shop || "Shop not given"}</bdi></h3>
                      <p>{procName(row.process)} · {longDate(row.created_at)}</p>
                    </div>
                    <div className="num">
                      <b>{loggedUnitCost(row)} each</b>
                      <p>{row.quantity.toLocaleString("en-US")} {row.quantity === 1 ? "part" : "parts"}</p>
                    </div>
                    <details>
                      <summary ref={index === limit - PAGE_SIZE ? firstNewReply : null}>
                        Review reply · <bdi>{replyPartLabel(row)}</bdi>
                      </summary>
                      <p>Check the supplier, revision, process and quantity before you rely on this price.</p>
                      <p>Part {row.evidence_sha256
                        ? <Link href={R.part(row.evidence_sha256)}><bdi>{row.part_id}</bdi></Link>
                        : <bdi>{row.part_id}</bdi>}</p>
                      {row.notes && <p dir="auto">{row.notes}</p>}
                    </details>
                  </article>
                ))}
                {replies.length > limit && (
                  <button type="button" className="btn sm" onClick={() => setLimit((n) => n + PAGE_SIZE)}>
                    Show {Math.min(PAGE_SIZE, replies.length - limit)} more
                  </button>
                )}
              </>
            )}
          </div>
        </Panel>
      </Content>
    </ShopWorld>
  );
}
