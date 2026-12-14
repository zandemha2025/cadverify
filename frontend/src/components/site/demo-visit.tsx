"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import type { QuantityView } from "@/lib/site/product-demo";

function useSelections() {
  const order = useState<QuantityView | null>(null);
  const hours = useState(80);
  const highlight = useState(true);
  return { order, hours, highlight };
}

const Visit = createContext<ReturnType<typeof useSelections> | null>(null);

// The public layout stays mounted when a visitor follows a guide. No URL,
// browser storage or account fields carry these presets into a new visit.
export function DemoVisit({ children }: { children: ReactNode }) {
  const selections = useSelections();
  return <Visit.Provider value={selections}>{children}</Visit.Provider>;
}

export function useDemoVisit() {
  const visit = useContext(Visit);
  if (!visit) throw new Error("Render product previews inside the public site layout");
  return visit;
}
