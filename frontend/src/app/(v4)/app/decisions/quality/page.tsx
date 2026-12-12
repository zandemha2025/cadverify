import { Suspense } from "react";
import { Quality } from "@/components/v4/decisions/quality-workspace";

export default function QualityPage() {
  return (
    <Suspense>
      <Quality />
    </Suspense>
  );
}
