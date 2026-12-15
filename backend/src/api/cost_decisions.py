"""Cost-decision API — persist/list/detail/export/share/compare.

Closes Phase 2 gap #3: the should-cost / make-vs-buy decision becomes a durable,
exportable, shareable, comparable artifact instead of an in-memory value that is
thrown away. Mirrors history.py (cursor pagination), pdf.py (PDF download),
share.py (share/unshare + public view).

Auth: every /api/v1/cost-decisions route is gated by require_role (which
composes require_api_key). The public GET /s/cost/{short_id} is intentionally
unauthenticated (mirrors the existing public analysis share route).

Routes (mounted at /api/v1/cost-decisions):
  GET    ""                      list (cursor paginated; filter part/process/date)
  GET    /latest-per-part        newest decision per part + the shop screens' fields
  GET    /compare?ids=a,b        structured diff of two owned decisions
  GET    /{id}                   scoped results with diagnostics (owner-scoped, 404)
  PUT    /{id}/disposition       persist/withdraw the four-way human outcome
  POST   /{id}/approve           approve/sign off a decision
  DELETE /{id}/approve           reopen approval
  GET    /{id}/pdf               cost-report PDF
  GET    /{id}/export.json       raw result_json
  GET    /{id}/export.csv        estimates / line-items CSV table
  POST   /{id}/share             create public share link
  DELETE /{id}/share             revoke share link

Public (mounted at /s):
  GET    /cost/{short_id}        sanitized public cost view (no owner PII, noindex)
"""
from __future__ import annotations

import json
import logging
from datetime import datetime, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import defer
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.org_context import caller_org_subquery
from src.auth.rate_limit import limiter
from src.auth.rbac import Role, require_org_writer, require_role
from src.auth.require_api_key import AuthedUser, require_api_key
from src.costing.price_scope import saved_detail
from src.db.engine import get_db_session
from src.db.models import CostDecision
from src.services import cost_decision_service as svc
from src.services import share_links
from src.services.share_links import ShareOptions
from src.services import cost_pdf_service

logger = logging.getLogger("cadverify.cost_decisions")

router = APIRouter(tags=["cost-decisions"])
public_cost_share_router = APIRouter(tags=["cost-decisions"])


class ReviewStamp(BaseModel, extra="forbid"):
    """Echo these timestamps directly from the displayed decision, preserving microseconds."""
    disposition_updated_at: str | None = Field(max_length=48)
    approved_at: str | None = Field(max_length=48)


class ReviewBody(BaseModel):
    expected_review: ReviewStamp | None = None


def _review_stamp(request: Request, user: AuthedUser, body: ReviewBody | None) -> dict | None:
    """An open workspace tab can predate review stamps. Never sign what it didn't display."""
    if body is not None and body.expected_review is not None:
        return body.expected_review.model_dump()
    if user.key_prefix == "session" and "x-scalecad-workspace-id" in request.headers:
        # The previous Part screen reads only detail. Records and integrations also read message.
        message = "Refresh this page and review the decision again. Nothing was saved."
        raise HTTPException(status_code=409, detail={
            "code": "decision_review_required", "message": message, "detail": message,
        })
    return None


class ApprovalBody(ReviewBody):
    note: str | None = Field(default=None, max_length=1000)


class SupplierTerms(BaseModel, extra="forbid"):
    usd_each: float | None = Field(gt=0, strict=True, allow_inf_nan=False)
    source: Literal["you", "parts_list"] | None


class DispositionBody(ReviewBody):
    expected_supplier: SupplierTerms | None = None
    disposition: Literal["inhouse", "outside", "acquire", "redesign", "supplier"] | None
    note: str | None = Field(default=None, max_length=1000)
    quantity: int | None = Field(default=None, gt=0, strict=True)
    # The route the user chose. Omitted: the engine's recommendation at the
    # quantity (the cheapest eligible route), as before.
    process: str | None = Field(default=None, min_length=1, max_length=64)
    material: str | None = Field(default=None, min_length=1, max_length=200)


def _parse_dt(value: str, field: str) -> datetime:
    try:
        dt = datetime.fromisoformat(value)
    except ValueError:
        raise HTTPException(
            status_code=400, detail=f"Invalid {field}: expected ISO 8601 datetime"
        )
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


@router.get("")
@limiter.limit("60/hour;500/day")
async def list_cost_decisions(
    request: Request,
    response: Response,
    cursor: str | None = Query(None, description="ULID cursor for pagination"),
    limit: int = Query(20, ge=1, le=100, description="Results per page (max 100)"),
    process: str | None = Query(None, description="Filter by make-now process"),
    mesh_hash: str | None = Query(None, min_length=1, max_length=128, description="Exact part identity"),
    created_after: str | None = Query(None, description="ISO datetime lower bound"),
    created_before: str | None = Query(None, description="ISO datetime upper bound"),
    user: AuthedUser = Depends(require_role(Role.viewer)),
    session: AsyncSession = Depends(get_db_session),
):
    """Paginated list of the caller's organization's saved cost decisions.

    W1 step 3: org-scoped (the tenant boundary) — in v1 the personal org makes
    this identical to the old per-user list; it never leaks another org's rows.
    """
    # Never the whole saved result (up to ~1 MB a record): the list shows only
    # its what-if label and rate-card stamp, read below from each record's slim
    # inputs (capacity report C6: 100 records cost 0.6-0.8 s a call).
    stmt = select(CostDecision).options(defer(CostDecision.result_json)).where(
        CostDecision.org_id == caller_org_subquery(user.user_id)
    )

    if cursor:
        stmt = stmt.where(CostDecision.ulid < cursor)
    if process:
        stmt = stmt.where(CostDecision.make_now_process == process)
    if mesh_hash is not None:
        stmt = stmt.where(CostDecision.mesh_hash == mesh_hash)
    if created_after:
        stmt = stmt.where(CostDecision.created_at >= _parse_dt(created_after, "created_after"))
    if created_before:
        stmt = stmt.where(CostDecision.created_at <= _parse_dt(created_before, "created_before"))

    stmt = stmt.order_by(CostDecision.ulid.desc()).limit(limit + 1)
    rows = (await session.execute(stmt)).scalars().all()

    has_more = len(rows) > limit
    items = rows[:limit]

    from src.services import catalog_inputs
    from src.services.rate_card_basis import basis_for

    inputs = await catalog_inputs.cost_inputs(session, [(d.id, d.ulid) for d in items])
    results = {d.ulid: inputs.get((d.id, d.ulid)) for d in items}
    rates = await basis_for(session, items[0].org_id, items, results=results) if items else {}
    changed = await svc.changed_supplier_records(session, items)
    return {
        "cost_decisions": [
            {**svc._list_item(d, result_json=results[d.ulid], supplier_changed=d.ulid in changed),
             "rates": rates.get(d.ulid)}
            for d in items
        ],
        "next_cursor": items[-1].ulid if has_more and items else None,
        "has_more": has_more,
    }


@router.get("/latest-per-part")
@limiter.limit("120/hour;1000/day")
async def latest_cost_decisions_per_part(
    request: Request,
    response: Response,
    limit: int = Query(500, ge=1, le=svc.LATEST_PARTS_MAX, description="Parts to list (max 500)"),
    detail_limit: int = Query(
        12, ge=0, le=svc.LATEST_DETAILS_MAX,
        description="How many of the newest parts carry their cost details (max 50)",
    ),
    user: AuthedUser = Depends(require_role(Role.viewer)),
    session: AsyncSession = Depends(get_db_session),
):
    """The newest saved decision for each part in the caller's organization,
    newest first, in ONE request: summaries for every part (``parts``), and for
    the newest ``detail_limit`` parts the fields the Rates and Real costs screens
    read (``details[].result``: assumptions, material class, the decision's pick
    per quantity, and the estimates at ``headline_qty``).

    Replaces a screen's per-record GET /{id} reads (up to 16 per load) so
    browsing stays well inside the per-route limits. Org-scoped like every
    cost-decision read; the full record stays at GET /{id}.
    """
    body = await svc.latest_per_part(
        session, user.user_id, limit=limit, detail_limit=detail_limit
    )
    # Already JSON-native (strings, numbers, lists, dicts, None), and large
    # (about 1 MB for 12 detailed parts): rendered as FastAPI renders a returned
    # dict, without first walking every value through jsonable_encoder, which
    # took most of the call. Same bytes, same headers.
    return JSONResponse(body)


@router.get("/compare")
@limiter.limit("60/hour;500/day")
async def compare_cost_decisions(
    request: Request,
    response: Response,
    ids: str = Query(..., description="Two comma-separated cost-decision ids, e.g. a,b"),
    user: AuthedUser = Depends(require_role(Role.viewer)),
    session: AsyncSession = Depends(get_db_session),
):
    """Structured diff of two owned cost decisions (unit cost by qty, make/tooling
    process, crossover qty, key driver deltas)."""
    parts = [p.strip() for p in ids.split(",") if p.strip()]
    if len(parts) != 2:
        raise HTTPException(
            status_code=400, detail="Provide exactly two ids: ?ids=<a>,<b>"
        )
    a = await svc.get_owned(session, parts[0], user.user_id)
    b = await svc.get_owned(session, parts[1], user.user_id)
    svc.require_usable_price(a)
    svc.require_usable_price(b)
    return svc.build_comparison(a, b)


@router.get("/{decision_id}")
@limiter.limit("60/hour;500/day")
async def get_cost_decision(
    decision_id: str,
    request: Request,
    response: Response,
    user: AuthedUser = Depends(require_role(Role.viewer)),
    session: AsyncSession = Depends(get_db_session),
):
    """Saved prices and exclusions for review. The JSON export retains the original."""
    d = await svc.get_owned(session, decision_id, user.user_id)
    from src.services.rate_card_basis import basis_for

    rates = (await basis_for(session, d.org_id, [d]))[d.ulid]
    return {
        "id": d.ulid,
        "filename": d.filename,
        "file_type": d.file_type,
        # Which rate card priced this record and which is in effect now (ce-10).
        "rates": rates,
        "label": d.label,
        "created_at": d.created_at.isoformat(),
        "engine_version": d.engine_version,
        # Private immutable source identity. Public shares intentionally omit
        # this value, but authenticated reviewers need it to prove the reopened
        # evidence belongs to the exact uploaded bytes rather than a same-name file.
        "mesh_hash": d.mesh_hash,
        **svc.listing_prices(d, d.result_json),
        "quantities": d.quantities or [],
        **share_links.fields(d),
        **(await _signoff_fields(session, d)),
        "result": saved_detail(d.result_json or {}),
    }


async def _signoff_fields(session: AsyncSession, d) -> dict:
    """The sign-off as people see it: who, when, the note, and whether it's out of date."""
    from src.services import signoff_service as so

    gov = await svc.private_governance(session, d)
    names = await so.names_for(session, [gov.get("approved_by_user_id")])
    # Clients patch an existing record after a change of outcome.
    gov.setdefault("supplier_basis_changed", False)
    return {**gov, "signoff": so.signoff_view(gov, names)}


async def _review_patch(session: AsyncSession, d: CostDecision) -> dict:
    """A review can retire a link. Return both changes to the buyer together."""
    return {"id": d.ulid, **(await _signoff_fields(session, d)), **share_links.state_fields(d)}


async def _require_signoff_role(session: AsyncSession, d, user: AuthedUser) -> None:
    """403 unless the caller's org role clears the org's sign-off rule."""
    from src.services import signoff_service as so

    role = await so.get_role(session, d.org_id)
    org_role = await so.org_role_of(session, d.org_id, user.user_id)
    if not so.may_sign_off(org_role, role, is_superadmin=user.role == Role.superadmin.value):
        raise HTTPException(status_code=403, detail={"code": "signoff_role_required",
                                                     "message": so.refusal(role)})


@router.put("/{decision_id}/disposition")
@limiter.limit("60/hour;300/day")
async def set_cost_decision_disposition(
    decision_id: str,
    body: DispositionBody,
    request: Request,
    response: Response,
    user: AuthedUser = Depends(require_org_writer),
    session: AsyncSession = Depends(get_db_session),
):
    """Persist a human sourcing outcome, or withdraw it with ``null``.

    This changes governance metadata only; the computed engine artifact remains
    byte-for-byte intact. A changed outcome automatically reopens prior signoff.
    """
    d = await svc.set_disposition_owned(
        session,
        decision_id,
        user.user_id,
        disposition=body.disposition,
        note=body.note,
        quantity=body.quantity,
        process=body.process,
        material=body.material,
        expected_review=_review_stamp(request, user, body),
        expected_supplier=body.expected_supplier.model_dump() if body.expected_supplier is not None else None,
    )
    return await _review_patch(session, d)


@router.post("/{decision_id}/approve")
@limiter.limit("60/hour;300/day")
async def approve_cost_decision(
    decision_id: str,
    body: ApprovalBody,
    request: Request,
    response: Response,
    user: AuthedUser = Depends(require_role(Role.analyst)),
    session: AsyncSession = Depends(get_db_session),
):
    """Approve/sign off a saved decision without changing its engine artifact.

    Who may sign off is the organization's rule (``/orgs/signoff``). A record
    that is out of date can't be signed off: what it was computed from changed.
    """
    d = await svc.get_owned(session, decision_id, user.user_id)
    await _require_signoff_role(session, d, user)
    d = await svc.approve_owned(
        session, decision_id, user.user_id, note=body.note, expected_review=_review_stamp(request, user, body)
    )
    return await _review_patch(session, d)


@router.delete("/{decision_id}/approve")
@limiter.limit("60/hour;300/day")
async def reopen_cost_decision_approval(
    decision_id: str,
    request: Request,
    response: Response,
    body: ReviewBody | None = None,
    user: AuthedUser = Depends(require_role(Role.analyst)),
    session: AsyncSession = Depends(get_db_session),
):
    """Reopen approval/signoff while keeping the saved decision immutable."""
    d = await svc.get_owned(session, decision_id, user.user_id)
    await _require_signoff_role(session, d, user)
    d = await svc.reopen_owned(session, decision_id, user.user_id, expected_review=_review_stamp(request, user, body))
    return await _review_patch(session, d)


@router.post("/{decision_id}/use-as-price")
@limiter.limit("60/hour;300/day")
async def use_what_if_as_price(
    decision_id: str,
    request: Request,
    response: Response,
    user: AuthedUser = Depends(require_org_writer),
    session: AsyncSession = Depends(get_db_session),
):
    """Make a what-if the part's current price (ce-17, ce-08): a new record with the
    what-if's engine result and no what-if marker. The what-if itself is unchanged."""
    d = await svc.adopt_what_if(session, user, decision_id)
    await session.commit()
    return {"id": d.ulid, "adopted_from": decision_id, **svc.governance_fields(d)}


@router.get("/{decision_id}/pdf")
@limiter.limit("60/hour;500/day")
async def download_cost_pdf(
    decision_id: str,
    request: Request,
    user: AuthedUser = Depends(require_role(Role.viewer)),
    session: AsyncSession = Depends(get_db_session),
) -> Response:
    """Download the cost-report PDF for a saved decision."""
    pdf_bytes, original_filename = await cost_pdf_service.get_or_generate_cost_pdf(
        decision_id, user.user_id, session
    )
    safe_name = cost_pdf_service.safe_cost_filename(original_filename, decision_id)
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{safe_name}"'},
    )


@router.get("/{decision_id}/export.json")
@limiter.limit("60/hour;500/day")
async def export_cost_json(
    decision_id: str,
    request: Request,
    response: Response,
    user: AuthedUser = Depends(require_role(Role.viewer)),
    session: AsyncSession = Depends(get_db_session),
):
    """Export the glass-box decision JSON plus its governance state."""
    d = await svc.get_owned(session, decision_id, user.user_id)
    svc.require_usable_price(d)
    from src.services.rate_card_basis import basis_for

    payload = {
        **(d.result_json or {}),
        "governance": await svc.private_governance(session, d),
        # Which rate card priced it, which is in effect, out of date or not (ce-14).
        "rates": (await basis_for(session, d.org_id, [d])).get(d.ulid),
    }
    return Response(
        content=json.dumps(payload, separators=(",", ":")),
        media_type="application/json",
        headers={
            "Content-Disposition": (
                f'attachment; filename="'
                f'{cost_pdf_service.safe_cost_filename(d.filename, d.ulid, "cost.json")}"'
            )
        },
    )


@router.get("/{decision_id}/export.csv")
@limiter.limit("60/hour;500/day")
async def export_cost_csv(
    decision_id: str,
    request: Request,
    user: AuthedUser = Depends(require_role(Role.viewer)),
    session: AsyncSession = Depends(get_db_session),
) -> Response:
    """The CSV of cost inputs (ce-14): one row per cost line, with the hours, rates, kg and
    $/kg behind it, the record id, when it was checked and exported, the rate card it was
    priced at and whether it's out of date. Lines retain the precision of the unit cost."""
    d = await svc.get_owned(session, decision_id, user.user_id)
    svc.require_usable_price(d)
    from src.services.rate_card_basis import basis_for

    rates = (await basis_for(session, d.org_id, [d])).get(d.ulid)
    csv_text = svc.build_cost_inputs_csv(d, governance=await svc.private_governance(session, d), rates=rates)
    name = cost_pdf_service.safe_cost_filename(d.filename, d.ulid, "cost.csv")
    return Response(
        content=csv_text,
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{name}"'},
    )


@router.post("/{decision_id}/share")
@limiter.limit("60/hour;500/day")
async def create_cost_share(
    decision_id: str,
    request: Request,
    response: Response,
    body: Optional[ShareOptions] = None,
    user: AuthedUser = Depends(require_org_writer),
    session: AsyncSession = Depends(get_db_session),
):
    """Share a cost decision: a public short URL (/s/cost/...) for a supplier that ends.

    Body (optional): ``{"expires_in_days": 1 | 7 | 30 | 90 | 365 | null,
    "expires_on": "YYYY-MM-DD", "include_cost": false, "include_cad": false,
    "note": "...", "quantity": 250}``. Omitted: 7 days, no cost, no CAD, and a
    link that is already on is returned unchanged. With a body, a new link is
    made (one that was on stops working).
    """
    if body is None:
        return await svc.create_share(decision_id, user.user_id, session, ShareOptions().expires_in_days)
    return await svc.create_share(decision_id, user.user_id, session, body.expires_in_days, options=body)


@router.delete("/{decision_id}/share")
@limiter.limit("60/hour;500/day")
async def revoke_cost_share(
    decision_id: str,
    request: Request,
    response: Response,
    user: AuthedUser = Depends(require_org_writer),
    session: AsyncSession = Depends(get_db_session),
):
    """Switch the link off now (its maker or an org admin). It then says so (410)."""
    await svc.revoke_share(decision_id, user.user_id, session)
    return {"message": "Share revoked"}


@public_cost_share_router.get("/cost/{short_id}/cad")
@limiter.limit("30/hour")
async def get_shared_cost_cad(
    short_id: str,
    request: Request,
    response: Response,
    session: AsyncSession = Depends(get_db_session),
):
    """The part's CAD file, when the link's sharer included it (no auth)."""
    from src.services import supplier_links

    filename, data = await supplier_links.record_cad(session, short_id)
    return Response(content=data, media_type="application/octet-stream", headers={
        "Content-Disposition": f'attachment; filename="{filename}"',
        "X-Robots-Tag": "noindex", "Cache-Control": "private, no-store"})


@public_cost_share_router.post("/cost/{short_id}/quote")
@limiter.limit("10/hour")
async def submit_shared_quote_back(
    short_id: str,
    request: Request,
    response: Response,
    session: AsyncSession = Depends(get_db_session),
):
    """Vendor quote-back: a supplier answers the share link with their actual
    price (and optional lead time). Lands as a quote-typed ground-truth record
    on the sharer's org + a notification. No auth: the short id IS the
    capability; rate-limited so a link can't be spammed."""
    import json as _json

    from src.services import quote_back

    try:
        payload = await request.json()
    except Exception:
        raise HTTPException(status_code=422, detail="Body must be JSON") from None
    if not isinstance(payload, dict):
        raise HTTPException(status_code=422, detail="Body must be a JSON object")
    response.headers["X-Robots-Tag"] = "noindex"
    try:
        return await quote_back.submit_quote_back(session, short_id, payload)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None


@public_cost_share_router.get("/cost/{short_id}")
@limiter.limit("120/hour")
async def get_shared_cost_decision(
    short_id: str,
    request: Request,
    response: Response,
    session: AsyncSession = Depends(get_db_session),
):
    """Public cost-decision view — sanitized (no owner PII), noindex, no auth."""
    data = await svc.get_shared(short_id, session)
    if data is None:
        raise HTTPException(status_code=404, detail="Shared cost decision not found")
    response.headers["X-Robots-Tag"] = "noindex"
    response.headers["Cache-Control"] = "private, no-store"
    return data
