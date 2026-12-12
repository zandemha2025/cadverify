"""Private tenant administration. Nothing here changes public deployment claims."""
from __future__ import annotations

from datetime import date
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StringConstraints
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.dashboard_session import COOKIE_NAME, unsign_payload
from src.auth.rate_limit import limiter
from src.auth.rbac import OrgAuthContext, OrgRole, require_org_role, require_org_writer
from src.db.engine import get_db_session
from src.services import tenant_audit as audit
from src.services import tenant_controls as controls
from src.services import tenant_vault as vault


_ADMIN = require_org_role(OrgRole.admin)


def _private(response: Response, organization: str | None = None, ctx: OrgAuthContext = Depends(_ADMIN)) -> None:
    if organization is not None and organization != ctx.org_id:
        raise HTTPException(409, "The active organization changed. Reload before continuing.")
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(tags=["tenant-controls"], dependencies=[Depends(_private)])
_WRITE = [Depends(require_org_writer)]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=240)]
Key = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,128}$")]
Digest = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]
Positive = Annotated[int, Field(strict=True, ge=1)]
Days = Annotated[int, Field(strict=True, ge=1, le=365)]


class _Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Command(_Input):
    command_id: Key
    expected_version: Annotated[int, Field(strict=True, ge=0)]


class Evidence(_Input):
    kind: Key
    processor: Name
    classification: Name
    region: Name
    key_owner: Name
    access: Name
    disposal: Name
    contract_ref: Name
    evidence_date: date
    decision: Literal["allowed", "forbidden", "unknown"]


class Versions(_Input):
    web: Name
    api: Name
    worker: Name
    schema_revision: Name = Field(alias="schema")


class ReviewPolicy(_Input):
    admin_seats: list[Literal["engineering", "quality", "purchasing"]] = Field(default_factory=list, max_length=3)
    max_delegation_days: Days = 365
    max_approval_days: Days | None = None
    separate_grantor: StrictBool = False
    separate_releaser: StrictBool = False


class Profile(_Input):
    legal_owner_id: Positive
    mode: Literal["standard", "restricted"] = "standard"
    region: Name | None = None
    incident_hold: StrictBool = False
    identity: Literal["local", "oidc_mfa"] = "local"
    recovery_admin_id: Positive | None = None
    max_key_days: Days | None = None
    versions: Versions | None = None
    inventory: list[Evidence] = Field(default_factory=list, max_length=64)
    review: ReviewPolicy = Field(default_factory=ReviewPolicy)


class PutProfile(Command):
    profile: Profile


class RetentionRule(_Input):
    data_class: Key
    days: Annotated[int, Field(strict=True, ge=1, le=36500)]
    origin: Literal["creation"] = "creation"
    method: Literal["delete", "provider_disposal"] = "delete"


class Retention(Command):
    rules: list[RetentionRule] = Field(min_length=1, max_length=32)


class Release(Command):
    reason: Name


class Hold(Release):
    resource: Digest | None = None


class Export(Command):
    acknowledge: Digest | None = None
    format: Literal["json", "csv"] = "json"


@router.get("")
@limiter.limit("120/hour")
async def overview(
    request: Request, response: Response,
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    return await controls.describe(session, await controls.admin(session, ctx))


@router.get("/administration")
@limiter.limit("120/hour")
async def administration(
    request: Request, response: Response,
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    login = unsign_payload(request.cookies.get(COOKIE_NAME, ""))
    return await controls.administration(session, ctx, bool(
        login and login.user_id == ctx.user_id and login.proof == "oidc_mfa"))


@router.get("/access")
@limiter.limit("120/hour")
async def staff_access(
    request: Request, response: Response, offset: int = Query(0, ge=0),
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    return await controls.staff_grants(session, ctx, offset)


@router.get("/objects")
@limiter.limit("120/hour")
async def list_objects(
    request: Request, response: Response, offset: int = Query(0, ge=0),
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    return await vault.receipts(session, await controls.admin(session, ctx), offset)


@router.put("/profile", dependencies=_WRITE)
@limiter.limit("60/hour")
async def profile(
    request: Request, response: Response, body: PutProfile,
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    login = unsign_payload(request.cookies.get(COOKIE_NAME, ""))
    return await controls.change(session, ctx, "profile", body.model_dump(mode="json", by_alias=True),
                                 mfa_session=bool(login and login.user_id == ctx.user_id and login.proof == "oidc_mfa"))


@router.put("/retention", dependencies=_WRITE)
@limiter.limit("60/hour")
async def retention(
    request: Request, response: Response, body: Retention,
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    return await controls.change(session, ctx, "retention", body.model_dump(mode="json"))


@router.post("/holds", dependencies=_WRITE)
@limiter.limit("60/hour")
async def hold(
    request: Request, response: Response, body: Hold,
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    return await controls.change(session, ctx, "hold", body.model_dump(mode="json"))


@router.post("/holds/{hold_id}/release", dependencies=_WRITE)
@limiter.limit("60/hour")
async def release_hold(
    request: Request, response: Response, hold_id: str, body: Release,
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    return await controls.change(session, ctx, "release_hold", body.model_dump(mode="json"), hold_id=hold_id)


@router.get("/audit")
@limiter.limit("120/hour")
async def audit_events(
    request: Request, response: Response, limit: int = Query(100, ge=1, le=500),
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    return {"items": await audit.events(session, await controls.admin(session, ctx), limit=limit)}


@router.post("/audit/export", dependencies=_WRITE)
@limiter.limit("120/hour")
async def export_audit(
    request: Request, response: Response, body: Export,
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    batch = await audit.export(session, await controls.admin(session, ctx), ctx.user_id, body.command_id,
                               body.expected_version, acknowledge=body.acknowledge)
    if body.format == "csv":
        return Response(content=audit.csv_bytes(batch["events"]), media_type="text/csv",
                        headers={"Cache-Control": "private, no-store", "X-Audit-Digest": batch["digest"]})
    return batch


@router.post("/objects", dependencies=_WRITE, status_code=201)
@limiter.limit("60/hour")
async def protected_upload(
    request: Request, response: Response, command_id: Key, expected_version: int = Query(ge=1),
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    return await vault.upload(session, await controls.admin(session, ctx), ctx.user_id,
                              command_id, expected_version, request)


@router.get("/objects/{object_id}")
@limiter.limit("120/hour")
async def protected_download(
    request: Request, response: Response, object_id: Key,
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    payload, digest = await vault.download(session, await controls.admin(session, ctx), ctx.user_id, object_id)
    return Response(content=payload, media_type="application/octet-stream",
                    headers={"Cache-Control": "private, no-store", "X-Content-SHA256": digest})


@router.get("/objects/{object_id}/disposal")
@limiter.limit("120/hour")
async def preview_disposal(
    request: Request, response: Response, object_id: Key,
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    return await vault.disposal(session, await controls.admin(session, ctx), ctx.user_id, object_id)


@router.post("/objects/{object_id}/dispose", dependencies=_WRITE)
@limiter.limit("60/hour")
async def dispose(
    request: Request, response: Response, object_id: Key, body: Command,
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    return await vault.disposal(session, await controls.admin(session, ctx), ctx.user_id,
                                object_id, version=body.expected_version)
