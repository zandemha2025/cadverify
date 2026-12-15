/**
 * READ side of the declared part-context (GET /api/v1/part-context/{mesh_hash}).
 *
 * `part-context.ts` only WRITES the world (PUT, on an explicit conditions edit). The
 * Part standing page needs to READ it back to render a part's lineage
 * (program → assembly → part) and its declared annual volume. This lives in a
 * separate module by contract (part-context.ts is a wired client we must not
 * rewrite) and goes SAME-ORIGIN through the authed proxy so the httpOnly session
 * cookie authenticates it — no API key touches the browser.
 *
 * Honesty: a 404 (no declared context for this part) is NOT an error — it is the
 * "no home yet" standing the design shows verbatim. We return `null` for it and
 * surface a real error string only for genuine failures (auth/network/5xx), so
 * the page never invents a program a part was never assigned to.
 */
import { workspaceFetch } from "../workspace-binding.ts";
import { API_BASE } from "../api-base.ts";

/** The org-scoped declared context for a part, exactly the shape the backend
 *  serializes (part_context_service.serialize_context). Every field is a USER
 *  assertion (`provenance: "user"`), never inferred. Fields the org never
 *  declared come back null. */
export interface PartContext {
  mesh_hash: string;
  program: string | null;
  parent_assembly: string | null;
  units_per_parent: number | null;
  annual_volume: number | null;
  /** Server-resolved BOM demand or the flat fallback, independent of pricing. */
  resolved_annual_volume?: number | null;
  annual_volume_basis?: "bom_rollup" | "declared" | "default";
  provenance: "user";
  /** the declared service world, only present when actually declared. */
  service_environment?: Record<string, unknown>;
  /** the declared part specs (finish, Ra, heat treatment, inspection,
   *  certifications), only present when actually declared. */
  part_specs?: Record<string, unknown>;
  /** BOM-rollup linkage (Slice 3), present only when the org tied this part to a
   *  persisted bom_edges tree — names the tree + this part's ref + vehicles/year so
   *  its annual volume rolls up from the real hierarchy instead of the flat field. */
  bom_assembly_key?: string | null;
  bom_child_ref?: string | null;
  bom_roots_per_year?: number | null;
  /** What the org pays today to buy the part (typed on its Decision view, or from a catalog run's parts list). */
  buy_price?: import("../../components/v4/part/buy-price").BuyPrice | null;
}

export interface PartContextResult {
  /** the declared context, or null when the org has declared none (a 404 — the
   *  honest "no home yet" state, never an error). */
  context: PartContext | null;
  /** a real failure (auth/network/5xx) — distinct from a clean "none declared". */
  error: string | null;
}

/**
 * Read a part's declared context. A 404 → `{context:null, error:null}` (the part
 * simply has no declared home yet); any other non-2xx → `{context:null, error}`
 * so the caller can tell the truth about WHY it could not be read, never faking a
 * lineage. Network failures are caught and returned the same way.
 */
export async function fetchPartContext(meshHash: string): Promise<PartContextResult> {
  let res: Response;
  try {
    res = await workspaceFetch(`${API_BASE}/part-context/${encodeURIComponent(meshHash)}`, {
      cache: "no-store",
    });
  } catch (e) {
    return { context: null, error: e instanceof Error && e.message ? e.message : "Network error" };
  }
  // 204 (org resolved, nothing declared) and the legacy 404 are the same
  // standing to this reader: no context, not an error.
  if (res.status === 404 || res.status === 204) return { context: null, error: null };
  if (!res.ok) {
    const body: Record<string, unknown> | null = await res.json().catch(() => null);
    const detail =
      (body?.detail as string) ||
      (body?.message as string) ||
      `part-context read failed (${res.status})`;
    return {
      context: null,
      error: typeof detail === "string" ? detail : JSON.stringify(detail),
    };
  }
  const context: PartContext | null = await res.json().catch(() => null);
  if (typeof context?.mesh_hash !== "string" || context.mesh_hash.toLowerCase() !== meshHash.toLowerCase()) {
    return { context: null, error: "The saved details for this part could not be read." };
  }
  return { context, error: null };
}
