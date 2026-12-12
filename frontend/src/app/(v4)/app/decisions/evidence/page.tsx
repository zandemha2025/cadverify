import { Suspense } from "react";
import { PriceEvidence } from "@/components/v4/decisions/price-evidence";

export default function PriceEvidencePage() {
  return (
    <Suspense>
      <PriceEvidence />
    </Suspense>
  );
}
