"use client";

import { useEffect, useRef, useState } from "react";
import { supplierTermsSeen, type SupplierTerms } from "@/lib/decision-review";
import { fetchPartContext } from "@/lib/verify/part-context-read";
import { buyPriceText } from "@/components/v4/part/buy-price";
import styles from "./supplier-review.module.css";

type Props = {
  recordId: string;
  meshHash: string | null | undefined;
  quantity: number;
  approved: boolean;
  busy: boolean;
  onConfirm: (terms: SupplierTerms) => void;
  onCancel: () => void;
};

type Offer = { terms: SupplierTerms; label: string };

async function readOffer(meshHash: string): Promise<Offer | null> {
  const { context, error } = await fetchPartContext(meshHash);
  if (error) return null;
  const price = context?.buy_price ?? null;
  return {
    terms: supplierTermsSeen(price),
    label: buyPriceText(price) ?? "No price entered. This choice will have no supplier cost.",
  };
}

export function SupplierReview({ recordId, meshHash, quantity, approved, busy, onConfirm, onCancel }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const [attempt, refresh] = useState(0);
  const [result, setResult] = useState<{ key: string; offer: Offer | null } | null>(null);
  // A reply for the previous record or lot must never enable this confirmation.
  const key = JSON.stringify([recordId, meshHash, quantity, attempt]);
  const offer = result?.key === key ? result.offer : undefined;

  useEffect(() => {
    panel.current?.focus();
    if (!meshHash) return;
    let active = true;
    readOffer(meshHash).catch(() => null).then((value) => {
      if (active) setResult({ key, offer: value });
    });
    return () => { active = false; };
  }, [meshHash, key]);

  return (
    <div ref={panel} tabIndex={-1} role="group" aria-label="Review supplier terms" className={styles.panel}>
      <strong>Keep buying from our supplier · {quantity.toLocaleString("en-US")} {quantity === 1 ? "part" : "parts"}</strong>
      <div role="status">
        {!meshHash ? "This record has no part reference. Recheck the file to record supplier terms."
          : offer === undefined ? "Checking the current supplier price…"
          : offer === null ? "Couldn’t check the supplier price. Nothing has been recorded."
          : <bdi dir="ltr">{offer.label}</bdi>}
      </div>
      {approved && offer && <span>Changing the decision or its note will reopen approval.</span>}
      <div className={styles.actions}>
        {offer && (
          <button type="button" className={styles.save} disabled={busy} onClick={() => onConfirm(offer.terms)}>
            {busy ? "Recording…" : offer.terms.usd_each === null ? "Record without price" : "Record supplier choice"}
          </button>
        )}
        {meshHash && offer !== undefined && (
          <button type="button" disabled={busy} onClick={() => refresh((i) => i + 1)}>
            {offer === null ? "Retry price" : "Refresh price"}
          </button>
        )}
        <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
