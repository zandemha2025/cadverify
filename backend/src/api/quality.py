"""Named, scoped quality checks with independently reviewed evidence."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.rate_limit import limiter
from src.auth.rbac import OrgAuthContext, OrgRole, require_org_role, require_org_writer
from src.db.engine import get_db_session
from src.services import quality


def _private(response: Response):
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(tags=["quality"], dependencies=[Depends(_private)])
_WRITE = [Depends(require_org_writer)]
DB = Annotated[AsyncSession, Depends(get_db_session)]


@router.get("/cases")
@limiter.limit("600/hour")
async def cases(
    request: Request,
    response: Response,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.viewer))],
    session: DB,
    offset: int = Query(0, ge=0, le=1000000),
    limit: int = Query(25, ge=1, le=50),
    eligible: bool = False,
    usage_id: str | None = Query(None, min_length=1, max_length=180),
):
    return await quality.cases(session, ctx, offset, limit, eligible, usage_id)


@router.get("/cases/{case_id}")
@limiter.limit("600/hour")
async def detail(
    request: Request,
    response: Response,
    case_id: str,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.viewer))],
    session: DB,
    version: int | None = Query(None, ge=1, le=2147483647),
):
    return await quality.detail(session, ctx, case_id, version)


@router.post("/cases", status_code=201, dependencies=_WRITE)
@limiter.limit("120/hour")
async def create(
    request: Request,
    response: Response,
    body: quality.Open,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.member))],
    session: DB,
):
    return await quality.create(session, ctx, body)


@router.post("/cases/{case_id}/events", status_code=201, dependencies=_WRITE)
@limiter.limit("240/hour")
async def change(
    request: Request,
    response: Response,
    case_id: str,
    body: quality.Change,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.member))],
    session: DB,
):
    return await quality.change(session, ctx, case_id, body)


@router.get("/cases/{case_id}/export")
@limiter.limit("120/hour")
async def export(
    request: Request,
    response: Response,
    case_id: str,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.viewer))],
    session: DB,
    version: int | None = Query(None, ge=1, le=2147483647),
):
    record = await quality.detail(session, ctx, case_id, version)
    if not record["integrity"]:
        raise HTTPException(409, "Evidence integrity could not be verified.")
    response.headers["Content-Disposition"] = (
        f'attachment; filename="quality-{record["id"]}-v{record["version"]}.json"'
    )
    return {k: v for k, v in record.items() if not k.startswith("can_")}
