import { Suspense } from "react";
import { SourceImports } from "@/components/v4/decisions/source-imports";

export default function SourceImportsPage() {
  return (
    <Suspense>
      <SourceImports />
    </Suspense>
  );
}
