"use client";

/**
 * The shell reads and refreshes usage for the signed-in account. This only
 * decides what to show up front. The server enforces the plan and limits.
 */
import * as React from "react";
import { useShell } from "../shell";
import { catalogAccess, type CatalogAccess } from "./catalog-model";

export function useCatalogAccess(): CatalogAccess {
  const { usage, uploadAccess } = useShell();
  return React.useMemo<CatalogAccess>(() => !usage && uploadAccess === "pending"
    ? { kind: "loading" }
    : catalogAccess(usage), [usage, uploadAccess]);
}

/** Whether the Many parts screens open for this account (the catalog run and its results). */
export function opensCatalog(a: CatalogAccess): boolean {
  return a.kind === "pilot" || a.kind === "free" || a.kind === "unknown";
}
