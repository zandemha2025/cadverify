"""Declared part-context API (W3.5 rung-1).

The read + declare surface for a part's optional, USER-DECLARED business context
(program / parent assembly / units-per-parent / annual volume). One row per
``(org_id, mesh_hash)``; it is what lets the portfolio roll-up state an honest
``$/year`` instead of only a per-unit price.

Tenancy: ORG-SCOPED. Both routes resolve the caller's org (``resolve_org``) and
filter by ``org_id`` so a caller never reads or writes another org's context
(cross-tenant test asserts a 404). Reads require the platform ``viewer`` role;
declaring a context requires ``analyst`` (the same role that authors decisions).

Honesty: a declared context is a USER assertion (``provenance: "user"``), never
inferred from the mesh. Nothing here fabricates a demand quantity or flips a cost
band to validated.
"""
from __future__ import annotations

import logging
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, StrictInt
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.org_context import resolve_org
from src.auth.rate_limit import limiter
from src.auth.rbac import Role, require_org_writer, require_role
from src.auth.require_api_key import AuthedUser
from src.db.engine import get_db_session
from src.db.models import PartContext
from src.services import bom_service
from src.services import catalog_service as catalog_svc
from src.services import part_context_service as svc

logger = logging.getLogger("cadverify.part_context")

router = APIRouter(tags=["part-context"])


class DeclareContextBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    program: Optional[str] = None
    parent_assembly: Optional[str] = None
    units_per_parent: Optional[StrictInt] = None
    annual_volume: Optional[StrictInt] = None
    # The declared service environment (machine-inventory §6) rides this existing
    # PUT: {max_temp_c, min_temp_c, pressure_bar, corrosive, sour_service, medium,
    # standard}. USER-declared, never inferred; validated in the service. `{}`
    # leaves a stored environment unchanged; explicit null clears it.
    service_environment: Optional[dict] = None
    # BOM-rollup linkage (Slice 3): name a persisted bom_edges tree + this part's
    # child_ref + vehicles/year, so the annual volume rolls up from the real
    # hierarchy. All optional — unset → the flat declared annual_volume, unchanged.
    bom_assembly_key: Optional[str] = None
    bom_child_ref: Optional[str] = None
    bom_roots_per_year: Optional[StrictInt] = None
    # Declared part specs (src.costing.part_specs): {finishes, ra_um, ra_unit,
    # heat_treatments, inspection, certifications, nadcap_processes}. USER-declared;
    # validated in the service (unknown fields/values are a 400). Explicit null or
    # {} clears them.
    part_specs: Optional[dict] = None
    # What the org pays today to buy the part: {"usd_each": 12.4} or
    # {"price_usd": 1250, "per": 100}. Stored with source "you" (it wins over a
    # parts list's price). Not an engine input: it moves the part between make
    # and buy and sets the saving, never marks a record out of date. null or {}
    # clears it.
    buy_price: Optional[dict] = None


def _require_shared_context(request: Request) -> None:
    if request.query_params:
        raise HTTPException(status_code=422, detail=(
            "This file has one shared context per organization. "
            "Filters for a site, revision or duty are unsupported."
        ))


async def _require_org(session: AsyncSession, user_id: int) -> str:
    """The caller's org, or 400 — a declared context must belong to a concrete
    org (matches ``rate_library``'s ``_write_org`` boundary)."""
    org_id = await resolve_org(session, user_id)
    if not org_id:
        raise HTTPException(status_code=400, detail="no organization for caller")
    return org_id


async def _context_payload(session: AsyncSession, org_id: str, row: PartContext) -> dict:
    payload = svc.serialize_context(row)
    demand = await bom_service.annual_volume_for_context(session, org_id, row)
    payload["resolved_annual_volume"] = demand["annual_volume"]
    payload["annual_volume_basis"] = demand["annual_volume_basis"]
    return payload


@router.get("")
@limiter.limit("120/hour;1000/day")
async def search_parts(
    request: Request,
    response: Response,
    limit: int = Query(300, ge=1, le=500, description="Newest parts to list (parts with declared specs are always listed)."),
    user: AuthedUser = Depends(require_role(Role.viewer)),
    session: AsyncSession = Depends(get_db_session),
):
    """The organization's parts with what search finds them by: file name, program and
    declared specs in words (``{"parts": [{mesh_hash, filename, program, specs}], "truncated"}``).
    Searching "anodize", "AS9100" or a tolerance found nothing (buyer-06)."""
    org_id = await resolve_org(session, user.user_id)
    if not org_id:
        return {"parts": [], "truncated": False}
    response.headers["Cache-Control"] = "no-store"
    return await svc.search_index(session, org_id, limit)


@router.get("/{mesh_hash}")
@limiter.limit("120/hour;1000/day")
async def get_part_context(
    request: Request,
    response: Response,
    mesh_hash: str,
    user: AuthedUser = Depends(require_role(Role.viewer)),
    session: AsyncSession = Depends(get_db_session),
):
    """The declared context for a part in the caller's org.

    200 with the context when one is declared; **204 No Content** when the org
    is resolved but this part has none — "no home yet" is a standing, not an
    error, and a 204 keeps it out of the browser console's error feed. 404 only
    when there is no resolved org to scope the read to. The lookup stays
    org-scoped either way, so no cross-tenant existence signal is added.
    """
    _require_shared_context(request)
    org_id = await resolve_org(session, user.user_id)
    if not org_id:
        raise HTTPException(status_code=404, detail="no declared context for part")
    row = await svc.get_context(session, org_id, mesh_hash)
    if row is None:
        response.status_code = 204
        return None
    return await _context_payload(session, org_id, row)


@router.put("/{mesh_hash}")
@limiter.limit("120/hour;600/day")
async def declare_part_context(
    request: Request,
    response: Response,
    mesh_hash: str,
    body: DeclareContextBody,
    user: AuthedUser = Depends(require_org_writer),
    session: AsyncSession = Depends(get_db_session),
):
    """Declare (upsert) a part's context. Idempotent on ``(org, mesh_hash)``.

    A non-positive ``units_per_parent`` / ``annual_volume`` is a 400 — those are
    physical counts and a value ``<= 0`` is nonsense. The response is always
    ``provenance: "user"`` (a declared assertion, never inferred).

    W6-1 (Wave-B): the response also carries a ``portfolio_delta`` — the recomputed
    portfolio row for this part + the per-program rollup, taken from the SAME
    ``build_portfolio`` path ``GET /portfolio`` uses. This lets the Programs view
    PATCH its in-memory portfolio from the write result instead of refetching the
    whole (rate-limited) portfolio on every edit, which previously drove the view
    into an hour-long 429 lockout during ordinary triage. The delta figures are
    byte-identical to a full refetch (never a drifted, client-invented rollup).
    """
    _require_shared_context(request)
    org_id = await _require_org(session, user.user_id)
    import copy

    from src.auth.rbac import OrgAuthContext
    from src.services.usage_access import is_controlled, lock_key, permitted
    from src.db.usages import PartUsage
    from sqlalchemy import select

    await lock_key(session, "mesh", org_id, mesh_hash.lower())
    if await is_controlled(session, org_id, mesh_hash):
        ctx = OrgAuthContext(org_id=org_id, user_id=user.user_id, role=user.role,
                             api_key_id=user.api_key_id, key_prefix=user.key_prefix, is_superadmin=False)
        rights = await permitted(session, ctx)
        ids = list(await session.scalars(select(PartUsage.id).where(
            PartUsage.org_id == org_id, PartUsage.mesh_hash == mesh_hash.lower(), PartUsage.id.in_(rights.keys()))))
        if not ids:
            raise HTTPException(404, "No declared context for part")
        raise HTTPException(409, {"code": "usage_required", "usage_ids": ids,
                                  "message": "Choose a usage and edit its current requirements."})

    before = copy.deepcopy(svc.engine_inputs(await svc.get_context(session, org_id, mesh_hash)))
    try:
        fields = body.model_dump(exclude_unset=True)
        if "buy_price" in fields:
            # A price typed here is the person's own: it wins over a parts list's.
            fields["buy_price"] = svc.normalize_buy_price(fields["buy_price"], source="you")
        row = await svc.upsert_context(
            session,
            org_id,
            mesh_hash,
            fields,
            created_by=user.user_id,
            owner_session=user.api_key_id == 0,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    # A change to what the engine reads (specs, service conditions) makes this
    # part's saved decisions, and any sign-off on them, out of date. Said plainly
    # on the record; the saved numbers are never edited.
    reasons = svc.changed_input_reasons(before, svc.engine_inputs(row))
    marked = 0
    if reasons:
        from src.services import cost_decision_service

        marked = await cost_decision_service.mark_part_decisions_stale(
            session, org_id, mesh_hash, reason=reasons[0])
    await session.commit()
    payload = await _context_payload(session, org_id, row)
    if reasons:
        payload["decisions_marked_stale"] = marked
    # Recompute AFTER commit so the delta reflects the persisted write (same code
    # path as the read endpoint — the client patches its state from this verbatim).
    payload["portfolio_delta"] = await catalog_svc.portfolio_delta(
        session, org_id, mesh_hash
    )
    return payload
