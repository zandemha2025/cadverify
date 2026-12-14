"use client";

import * as React from "react";
import { CircleDashed, ShieldCheck } from "lucide-react";
import { cn } from "@/lib/utils";
import type { CostConfidence } from "@/lib/api";
import { rangeBasis, usableInterval } from "../../lib/cost-range.ts";
import { priceRange } from "../../lib/verify/price-range.ts";
import { USD } from "../../lib/verify/tokens.ts";

/** The interval track: low ── point ── high, hatched when not yet validated. */
export function ConfidenceTrack({
  confidence,
  className,
}: {
  confidence: CostConfidence;
  className?: string;
}) {
  const c = confidence;
  const range = priceRange(c);
  if (!range) return null;
  const pf = range.fraction;
  return (
    <div className={cn("w-full", className)}>
      <div className="relative h-2 w-full rounded-full bg-band-track">
        {/* the band fill — solid if validated, hatched (provisional) if not */}
        <div
          className={cn(
            "absolute inset-y-0 left-0 right-0 rounded-full",
            c.validated ? "bg-band-fill/80" : "bg-band-fill/20 cv-hatch"
          )}
        />
        {pf != null && <span
          className="absolute top-1/2 h-3.5 w-[2px] -translate-x-1/2 -translate-y-1/2 rounded-[1px] bg-band-fill"
          style={{ left: `${pf * 100}%` }}
          aria-hidden
        />}
      </div>
      <div className="num mt-1 flex justify-between text-micro text-muted-foreground">
        <span>{USD(c.low_usd, 2)}</span>
        {pf != null && <span className="font-semibold text-foreground">{USD(c.point_usd, 2)}</span>}
        <span>{USD(c.high_usd, 2)}</span>
      </div>
    </div>
  );
}

export function ConfidenceLabel({
  confidence,
  className,
}: {
  confidence: CostConfidence;
  className?: string;
}) {
  const c = confidence;
  if (!usableInterval(c)) return null;
  const Icon = c.validated ? ShieldCheck : CircleDashed;
  return (
    <p className={cn("flex items-start gap-1.5 text-xs", c.validated ? "text-prov-shop" : "text-muted-foreground", className)}>
      <Icon className="mt-px size-3.5 shrink-0" aria-hidden />
      <span title={c.basis}>{rangeBasis(c)}</span>
    </p>
  );
}

export function ConfidenceInterval({
  confidence,
  className,
}: {
  confidence: CostConfidence;
  className?: string;
}) {
  const c = confidence;
  if (!usableInterval(c)) return null;
  return (
    <div className={cn("space-y-2", className)}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="cv-eyebrow">{Number.isFinite(c.level) ? `${Math.round(c.level * 100)}% interval` : "Estimated range"}</span>
        <span className="num text-xs text-muted-foreground">
          {USD(c.low_usd, 2)} – {USD(c.high_usd, 2)} / unit
        </span>
      </div>
      <ConfidenceTrack confidence={c} />
      <ConfidenceLabel confidence={c} />
    </div>
  );
}

export function ConfidenceChip({
  confidence,
  className,
}: {
  confidence: CostConfidence;
  className?: string;
}) {
  const c = confidence;
  const range = priceRange(c);
  if (!range) return null;
  const Icon = c.validated ? ShieldCheck : CircleDashed;
  return (
    <span
      title={c.basis}
      className={cn(
        "num inline-flex items-center gap-1 rounded-xs border px-1.5 py-0.5 text-micro font-medium",
        c.validated
          ? "border-prov-shop-border bg-prov-shop-bg text-prov-shop"
          : "border-border bg-muted text-muted-foreground",
        className
      )}
    >
      <Icon className="size-3" aria-hidden />
      {range.text}
    </span>
  );
}
