"use client";

import { useEffect, useRef, useState } from "react";
import { fetchPartContext } from "@/lib/verify/part-context-read";
import { supplierTermsSeen, type SupplierTerms } from "@/lib/decision-review";
import { buyPriceText } from "@/components/v4/part/buy-price";
import styles from "./supplier-review.module.css";

interface Props {
  recordId: string;
  meshHash: string | null | undefined;
  quantity: number;
  approved?: boolean;
  busy: boolean;
  onConfirm: (terms: SupplierTerms) => void;
  onCancel: () => void;
}

type Offer = { terms: SupplierTerms; label: string };

async function currentOffer(mesh: string): Promise<Offer | null> {
  const { context, error } = await fetchPartContext(mesh);
  if (error) return null;
  const price = context?.buy_price ?? null;
  const terms = supplierTermsSeen(price);
  return { terms, label: buyPriceText(price) ?? "No price entered. This choice will have no supplier cost." };
}

/** Read only when asked. Never carry an offer across records, parts or quantities. */
export function SupplierReview({ recordId, meshHash, quantity, approved, busy, onConfirm, onCancel }: Props) {
  const [attempt, refresh] = useState(0);
  const [answer, setAnswer] = useState<{ key: string; offer: Offer | null } | null>(null);
  const key = JSON.stringify([recordId, meshHash, quantity, attempt]);
  const offer = answer?.key === key ? answer.offer : undefined;
  const group = useRef<HTMLDivElement>(null);

  useEffect(() => {
    group.current?.focus();
    if (!meshHash) return;
    let active = true;
    currentOffer(meshHash).catch(() => null).then((value) => {
      if (active) setAnswer({ key, offer: value });
    });
    return () => { active = false; };
  }, [meshHash, key]);

  return (
    <div ref={group} tabIndex={-1} role="group" aria-label="Review supplier terms" className={styles.panel}>
      <strong>Keep buying from our supplier · {quantity.toLocaleString("en-US")} {quantity === 1 ? "part" : "parts"}</strong>
      <div role="status">
        {!meshHash ? "This record has no part reference. Recheck the file to record supplier terms."
          : offer === undefined ? "Checking the current supplier price…"
          : offer === null ? "Couldn’t check the supplier price. Nothing has been recorded."
          : <bdi dir="ltr">{offer.label}</bdi>}
      </div>
      {approved && offer ? <span>Changing the decision or its note will reopen approval.</span> : null}
      <div className={styles.actions}>
        {offer && (
          <button type="button" className={styles.save} disabled={busy} onClick={() => onConfirm(offer.terms)}>
            {busy ? "Recording…" : offer.terms.usd_each === null ? "Record without price" : "Record supplier choice"}
          </button>
        )}
        {meshHash && offer !== undefined && (
          <button type="button" disabled={busy} onClick={() => refresh((n) => n + 1)}>
            {offer === null ? "Retry price" : "Refresh price"}
          </button>
        )}
        <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
