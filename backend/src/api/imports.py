"""Organization-admin file exchange. Publication here only updates the local snapshot."""

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.rate_limit import limiter
from src.auth.rbac import OrgAuthContext, OrgRole, require_org_role, require_org_writer
from src.db.engine import get_db_session
from src.imports import sandbox, service, worksheet_store
from src.imports.contracts import (
    Decision,
    Execute,
    Preview,
    Proposal,
    Publish,
    Restore,
    Sha256,
    Source,
)
from src.imports.samples import sample


def _private(response: Response):
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(tags=["imports"], dependencies=[Depends(_private)])
_WRITE = [Depends(require_org_writer)]
Session = Annotated[AsyncSession, Depends(get_db_session)]
Offset = Annotated[int, Query(ge=0, le=10_000_000)]


@router.get("/samples/{source}")
@limiter.limit("600/hour")
async def example(
    request: Request,
    response: Response,
    source: Source,
    session: Session,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.admin))],
):
    await service.member(session, ctx)
    return sample(source)


@router.post("/preview", status_code=201, dependencies=_WRITE)
@limiter.limit("120/hour")
async def preview(
    request: Request,
    response: Response,
    body: Preview,
    session: Session,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.admin))],
):
    return await service.preview(session, ctx, body)


@router.get("")
@limiter.limit("600/hour")
async def batches(
    request: Request,
    response: Response,
    session: Session,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.admin))],
    offset: Offset = 0,
    limit: Annotated[int, Query(ge=1, le=50)] = 25,
):
    return await service.batches(session, ctx, offset, limit)


@router.post("/worksheets/columns")
@limiter.limit("240/hour")
async def worksheet_columns(
    request: Request,
    response: Response,
    body: worksheet_store.File,
    session: Session,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.admin))],
):
    return await worksheet_store.inspect(session, ctx, body)


@router.post("/worksheets", status_code=201, dependencies=_WRITE)
@limiter.limit("120/hour")
async def check_worksheet(
    request: Request,
    response: Response,
    body: worksheet_store.Check,
    session: Session,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.admin))],
):
    return await worksheet_store.save(session, ctx, body)


@router.get("/worksheets/{batch_id}")
@limiter.limit("240/hour")
async def worksheet_detail(
    request: Request,
    response: Response,
    batch_id: str,
    session: Session,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.admin))],
):
    return await worksheet_store.detail(session, ctx, batch_id)


@router.get("/worksheets/{batch_id}/evidence")
@limiter.limit("120/hour")
async def worksheet_evidence(
    request: Request,
    response: Response,
    batch_id: str,
    digest: Sha256,
    session: Session,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.admin))],
):
    return await worksheet_store.download(session, ctx, batch_id, digest)


@router.get("/{batch_id}")
@limiter.limit("600/hour")
async def detail(
    request: Request,
    response: Response,
    batch_id: str,
    session: Session,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.admin))],
):
    result = await service.detail(session, ctx, batch_id)
    return {**result, "simulation": await sandbox.panel(session, ctx, result)}


@router.get("/{batch_id}/rows")
@limiter.limit("600/hour")
async def rows(
    request: Request,
    response: Response,
    batch_id: str,
    session: Session,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.admin))],
    offset: Offset = 0,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    status: Literal["accepted", "unchanged", "duplicate", "rejected"] | None = None,
):
    return await service.rows(session, ctx, batch_id, offset, limit, status)


@router.post("/{batch_id}/publish", dependencies=_WRITE)
@limiter.limit("120/hour")
async def publish(
    request: Request,
    response: Response,
    batch_id: str,
    body: Publish,
    session: Session,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.admin))],
):
    return await service.publish(session, ctx, batch_id, body.digest)


@router.post("/{batch_id}/restore", dependencies=_WRITE)
@limiter.limit("60/hour")
async def restore(
    request: Request,
    response: Response,
    batch_id: str,
    body: Restore,
    session: Session,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.admin))],
):
    return await service.restore(session, ctx, batch_id, body)


@router.post("/{batch_id}/proposals", status_code=201, dependencies=_WRITE)
@limiter.limit("60/hour")
async def propose(
    request: Request,
    response: Response,
    batch_id: str,
    body: Proposal,
    session: Session,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.admin))],
):
    return await sandbox.propose(session, ctx, batch_id, body)


@router.get("/{batch_id}/proposals/{proposal_id}")
@limiter.limit("120/hour")
async def proposal(
    request: Request,
    response: Response,
    batch_id: str,
    proposal_id: str,
    session: Session,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.admin))],
):
    return await sandbox.detail(session, ctx, batch_id, proposal_id)


@router.post("/{batch_id}/proposals/{proposal_id}/review", dependencies=_WRITE)
@limiter.limit("60/hour")
async def review(
    request: Request,
    response: Response,
    batch_id: str,
    proposal_id: str,
    body: Decision,
    session: Session,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.admin))],
):
    return await sandbox.review(session, ctx, batch_id, proposal_id, body)


@router.post("/{batch_id}/proposals/{proposal_id}/simulate", dependencies=_WRITE)
@limiter.limit("60/hour")
async def simulate(
    request: Request,
    response: Response,
    batch_id: str,
    proposal_id: str,
    body: Execute,
    session: Session,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.admin))],
):
    return await sandbox.execute(session, ctx, batch_id, proposal_id, body)
