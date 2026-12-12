"""Controlled design usages and the internal approval queue."""
from __future__ import annotations

from datetime import date
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StrictBool, StringConstraints, model_validator
from sqlalchemy.ext.asyncio import AsyncSession

from src.api.admission import admit_analysis
from src.auth.kill_switch import require_kill_switch_open
from src.auth.rate_limit import limiter
from src.auth.rbac import OrgAuthContext, OrgRole, require_org_role, require_org_writer
from src.db.engine import get_db_session
from src.services import usage_reviews as reviews
from src.services import usage_service as service
from src.services.usage_access import read_usage_artifact, require_usage


def _private(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(tags=["usages"], dependencies=[Depends(_private)])
_WRITE = [Depends(require_org_writer)]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=180)]
Reason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
Digest = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]
Count = Annotated[int, Field(strict=True, ge=1, le=2_147_483_647)]
Action = Literal["read", "write", "admin", "release", "engineering", "quality", "purchasing"]


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Design(_Body):
    source: Name
    part_number: Name
    revision: Name
    iteration: Name
    configuration: Name = "default"
    representation: Name = "source"
    units: Literal["mm", "inch"]
    lifecycle: Literal["draft", "released"] = "draft"
    evidence: Reason
    valid_from: AwareDatetime | None = None
    valid_to: AwareDatetime | None = None


class Fabrication(_Body):
    assembly_sha256: Digest
    lot: Count
    shop_process: Name
    inspection: Name
    breakdown_sha256: Digest
    breakdown: dict | None = None


QualityName = Annotated[Name, StringConstraints(pattern=r"^[^\x00-\x1f]+$")]


class QualityRequirement(_Body):
    lot: QualityName
    specification: QualityName


class Requirements(_Body):
    quality: QualityRequirement | None = None
    fabrication: Fabrication | None = None
    quantity: Count | None = None
    annual_volume: Count | None = None
    parent_assembly: Name | None = None
    units_per_parent: Count | None = None
    bom_roots_per_year: Count | None = None
    demand_year: Annotated[int, Field(strict=True, ge=1900, le=9999)] | None = None
    demand_basis: Literal["flat", "bom", "replacement", "repair"] | None = None
    material: Name | None = None
    grade: Name | None = None
    process: Name | None = None
    tolerance_class: Literal["standard", "precision", "tight"] | None = None
    part_specs: dict | None = None
    service_environment: dict | None = None
    buy_price: dict | None = None
    source_revision: Name | None = None
    sensitivity: Name | None = None
    assignee: Count | None = None
    due_date: date | None = None
    valid_from: AwareDatetime | None = None
    valid_to: AwareDatetime | None = None


class Command(_Body):
    command_id: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,128}$")]
    expected_version: Count


class Create(_Body):
    command_id: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,128}$")]
    expected_version: Annotated[int, Field(strict=True, ge=0, le=0)]
    mesh_hash: Digest
    design: Design
    program: Name
    site: Name
    occurrence: Name
    duty: Name
    variant: Name
    requirements: Requirements


class Edit(Command):
    requirements: Requirements


class Grant(Command):
    user_id: Count
    api_key_id: Count | None = None
    action: Action
    reason: Reason
    policy_version: Literal[1] = 1
    valid_from: AwareDatetime | None = None
    expires_at: AwareDatetime | None = None


class Revoke(Command):
    reason: Reason


class Decision(Command):
    expected_decision_id: Name | None = None
    cost_decision_id: Name | None = None
    rerun: StrictBool = False


class BatchLine(_Body):
    usage_id: Name
    expected_version: Count
    expected_decision_id: Name | None = None


class DecisionBatch(_Body):
    command_id: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,128}$")]
    lines: Annotated[list[BatchLine], Field(min_length=1, max_length=20)]


class Transition(_Body):
    command_id: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,128}$")]
    expected_version: Annotated[int, Field(strict=True, ge=0)]
    preview_digest: Digest
    action: Literal["capture", "review", "enable", "freeze", "replay", "rollback"]
    acknowledge_difference: StrictBool = False
    mesh_hash: Digest | None = None
    usage_id: Name | None = None
    reason: Reason


class Review(Command):
    seat: Literal["engineering", "quality", "purchasing"]
    action: Literal["approve", "reject", "withdraw"]
    snapshot_hash: Digest
    reason: Reason
    exception_scope: Reason | None = None
    valid_until: AwareDatetime | None = None
    expected_grant_id: Name | None = None
    expected_review_id: Name | None = None

    @model_validator(mode="after")
    def _review_context(self):
        fields = self.model_fields_set & {"expected_grant_id", "expected_review_id"}
        if fields and (len(fields) != 2 or not self.expected_grant_id):
            raise ValueError("Supply the active delegation and last review ID or null for a first review.")
        return self


@router.get("")
@limiter.limit("600/hour")
async def list_usages(
    request: Request, response: Response, mesh_hash: str | None = None,
    program: str | None = None, site: str | None = None, status: str | None = None,
    due_before: date | None = None, reason: str | None = None,
    owner: int | None = None, role: Action | None = None,
    selection: str | None = Query(None, max_length=539, pattern=r"^[0-9A-HJKMNP-TV-Z]{26}(,[0-9A-HJKMNP-TV-Z]{26}){0,19}$"),
    offset: int = Query(0, ge=0), limit: int = Query(100, ge=1, le=500),
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.viewer)),
    session: AsyncSession = Depends(get_db_session),
):
    filters = {"mesh_hash": mesh_hash, "program": program, "site": site, "status": status,
               "owner": owner, "role": role, "reason": reason, "due_before": due_before,
               "selection": selection.split(",") if selection else None}
    return await reviews.queue(session, ctx, filters=filters, offset=offset, limit=limit)


@router.post("", status_code=201, dependencies=_WRITE)
@limiter.limit("120/hour")
async def create_usage(
    request: Request, response: Response, body: Create,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.admin)),
    session: AsyncSession = Depends(get_db_session),
):
    values = body.model_dump(mode="json")
    if body.requirements.quality is None:
        # Preserve the receipt fingerprint for requests sent before lot binding was available.
        del values["requirements"]["quality"]
    uid = await service.create_usage(session, ctx, values)
    return await reviews.detail(session, ctx, uid)


@router.get("/record-access")
@limiter.limit("600/hour")
async def record_access(
    request: Request, response: Response, mesh_hash: Digest, record_id: Name,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.viewer)),
    session: AsyncSession = Depends(get_db_session),
):
    """Can a completed browser check still show this exact file-only price?"""
    from sqlalchemy import select
    from sqlalchemy.orm import load_only

    from src.auth.org_context import caller_org_subquery
    from src.db.models import CostDecision

    # The same legacy ORM guard as the saved-record read suppresses controlled
    # hashes. Do not disclose whether a missing answer has a grant elsewhere.
    row = await session.scalar(select(CostDecision).options(load_only(CostDecision.ulid)).where(
        CostDecision.org_id == ctx.org_id, CostDecision.org_id == caller_org_subquery(ctx.user_id),
        CostDecision.ulid == record_id, CostDecision.mesh_hash == mesh_hash,
    ))
    return {"available": row is not None}


@router.get("/impact")
@limiter.limit("120/hour")
async def usage_impact(
    request: Request, response: Response, mesh_hash: Digest,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.admin)),
    session: AsyncSession = Depends(get_db_session),
):
    return await service.impact(session, ctx, mesh_hash)


@router.get("/portfolio")
@limiter.limit("120/hour")
async def demand_portfolio(
    request: Request, response: Response, year: int = Query(ge=1900, le=9999), download: bool = False,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.viewer)),
    session: AsyncSession = Depends(get_db_session),
):
    from src.services.usage_portfolio import portfolio

    if download:
        response.headers["Content-Disposition"] = f'attachment; filename="declared-demand-{year}.json"'
    return await portfolio(session, ctx, year)


@router.post("/decision-batch", status_code=201, dependencies=_WRITE)
@limiter.limit("12/hour")
async def freeze_batch(
    request: Request, response: Response, body: DecisionBatch,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.member)),
    session: AsyncSession = Depends(get_db_session),
):
    return await reviews.make_batch(session, ctx, body.model_dump(exclude_none=True))


@router.get("/transition")
@limiter.limit("120/hour")
async def transition_preview(
    request: Request, response: Response,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.admin)),
    session: AsyncSession = Depends(get_db_session),
):
    from src.services.usage_transition import transition

    return await transition(session, ctx)


@router.post("/transition", dependencies=_WRITE)
@limiter.limit("240/hour")
async def transition_change(
    request: Request, response: Response, body: Transition,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.admin)),
    session: AsyncSession = Depends(get_db_session),
):
    from src.services.usage_transition import transition

    return await transition(session, ctx, body.model_dump())


@router.get("/{usage_id}")
@limiter.limit("600/hour")
async def get_usage(
    request: Request, response: Response, usage_id: str,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.viewer)),
    session: AsyncSession = Depends(get_db_session),
):
    return await reviews.detail(session, ctx, usage_id)


@router.patch("/{usage_id}", dependencies=_WRITE)
@limiter.limit("120/hour")
async def update_usage(
    request: Request, response: Response, usage_id: str, body: Edit,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.member)),
    session: AsyncSession = Depends(get_db_session),
):
    await service.edit_usage(session, ctx, usage_id, body.model_dump(mode="json", exclude_unset=True))
    return await reviews.detail(session, ctx, usage_id)


@router.get("/{usage_id}/members")
@limiter.limit("120/hour")
async def eligible_members(
    request: Request, response: Response, usage_id: str,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.admin)),
    session: AsyncSession = Depends(get_db_session),
):
    return await service.members(session, ctx, usage_id)


@router.post("/{usage_id}/grants", status_code=201, dependencies=_WRITE)
@limiter.limit("240/hour")
async def grant_access(
    request: Request, response: Response, usage_id: str, body: Grant,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.admin)),
    session: AsyncSession = Depends(get_db_session),
):
    return await service.grant_action(session, ctx, usage_id, body.model_dump(mode="json"))


@router.post("/{usage_id}/grants/{grant_id}/revoke", dependencies=_WRITE)
@limiter.limit("240/hour")
async def revoke_access(
    request: Request, response: Response, usage_id: str, grant_id: str, body: Revoke,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.admin)),
    session: AsyncSession = Depends(get_db_session),
):
    return await service.grant_action(session, ctx, usage_id, body.model_dump(mode="json"), grant_id)


@router.post("/{usage_id}/decisions", status_code=201, dependencies=_WRITE)
@limiter.limit("60/hour")
async def freeze_decision(
    request: Request, response: Response, usage_id: str, body: Decision,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.member)),
    session: AsyncSession = Depends(get_db_session),
):
    return await reviews.make_decision(session, ctx, usage_id, body.model_dump(mode="json"))


@router.post("/{usage_id}/decisions/{decision_id}/reviews", dependencies=_WRITE)
@limiter.limit("120/hour")
async def review_decision(
    request: Request, response: Response, usage_id: str, decision_id: str, body: Review,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.member)),
    session: AsyncSession = Depends(get_db_session),
):
    omitted = {"expected_grant_id", "expected_review_id"} if body.expected_grant_id is None else set()
    return await reviews.review(session, ctx, usage_id, decision_id, body.model_dump(mode="json", exclude=omitted))


@router.get("/{usage_id}/history")
@limiter.limit("240/hour")
async def list_history(
    request: Request, response: Response, usage_id: str,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.viewer)),
    session: AsyncSession = Depends(get_db_session),
):
    return await reviews.history(session, ctx, usage_id)


@router.get("/{usage_id}/source")
@limiter.limit("120/hour")
async def download_source(
    request: Request, response: Response, usage_id: str, expected_version: int = Query(ge=1),
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.viewer)),
    session: AsyncSession = Depends(get_db_session),
):
    data, suffix = await read_usage_artifact(session, ctx, usage_id, expected_version)
    return Response(content=data, media_type="application/octet-stream",
                    headers={"Cache-Control": "private, no-store", "Content-Disposition": f'attachment; filename="source{suffix}"'})


@router.get("/{usage_id}/preview.glb", dependencies=[Depends(require_kill_switch_open)])
@limiter.limit("120/hour;1000/day")
async def preview_usage(
    request: Request, usage_id: str, expected_version: int = Query(ge=1),
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.viewer)),
    session: AsyncSession = Depends(get_db_session),
    _admission: None = Depends(admit_analysis),
):
    from src.api.part_preview import build_geometry
    from src.services.tenant_controls import authorized_event

    data, suffix = await read_usage_artifact(session, ctx, usage_id, expected_version)
    before = await require_usage(session, ctx, usage_id, expected_version=expected_version)
    # Release the read lock and the connection while the parser runs. A withdrawal in
    # the meantime must take effect before we send even a derived mesh.
    await session.commit()
    glb, headers = await build_geometry(data, suffix, before["design"]["units"], before["org_id"], before["mesh_hash"])
    after = await require_usage(session, ctx, usage_id, expected_version=expected_version, lock=True)
    if not after["active"] or before["mesh_hash"] != after["mesh_hash"] or before["design"] != after["design"]:
        raise HTTPException(409, "The active design has changed. Reload the record.")
    await authorized_event(session, after["org_id"], ctx.user_id, "usage.preview", usage_id, revision=expected_version)
    return Response(content=glb, media_type="model/gltf-binary", headers={**headers, "Cache-Control": "private, no-store"})
