import { Suspense } from "react";
import { DecisionQueue } from "@/components/v4/decisions/queue";

export default function DecisionsPage() {
  return <Suspense><DecisionQueue /></Suspense>;
}
