"""Read-only planning calculations and versioned internal simulations."""

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.rate_limit import limiter
from src.auth.rbac import OrgAuthContext, OrgRole, require_org_role, require_org_writer
from src.db.engine import get_db_session
from src.planning import examples, service
from src.planning.assumptions import validation_message
from src.planning.contracts import Create, Preview, QuantityCheck, Review, Revision, Worksheet


def _private(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"


class PlanningRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def checked(request: Request) -> Response:
            try:
                return await handler(request)
            except RequestValidationError as exc:
                raise HTTPException(
                    422,
                    validation_message(exc.body, exc.errors()),
                    headers={"Cache-Control": "private, no-store"},
                ) from None

        return checked


router = APIRouter(tags=["planning"], dependencies=[Depends(_private)], route_class=PlanningRoute)
_WRITE = [Depends(require_org_writer)]
Version = Annotated[int | None, Query(ge=1, le=2_147_483_647)]
PageSize = Annotated[int, Query(ge=1, le=50)]


@router.get("/samples/{sector}")
@limiter.limit("600/hour")
async def sample(
    request: Request,
    response: Response,
    sector: Literal["spares", "tooling"],
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.viewer))],
):
    if not examples.exercises_enabled():
        raise HTTPException(404, "Unknown planning example")
    return await service.sample(sector)


@router.get("/examples")
@limiter.limit("600/hour")
async def examples_list(
    request: Request,
    response: Response,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.viewer))],
):
    return examples.catalog() if examples.exercises_enabled() else []


@router.get("/examples/{name}")
@limiter.limit("600/hour")
async def example(
    request: Request,
    response: Response,
    name: str,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.viewer))],
    session: Annotated[AsyncSession, Depends(get_db_session)],
    calculate: bool = False,
):
    if not examples.exercises_enabled() or name not in examples.EXAMPLES:
        raise HTTPException(404, "Unknown planning example")
    body = examples.preview_body(name)
    if calculate:
        run = await service.preview(session, ctx, Preview.model_validate(body))
        return {"title": examples.EXAMPLES[name], **run}
    return body


@router.post("/quantity-check")
@limiter.limit("600/hour")
async def quantity_check(
    request: Request,
    response: Response,
    body: QuantityCheck,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.viewer))],
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await service.quantity_check(session, ctx, body)


@router.post("/preview")
@limiter.limit("600/hour")
async def preview(
    request: Request,
    response: Response,
    body: Preview,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.viewer))],
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await service.preview(session, ctx, body)


@router.post("/worksheet")
@limiter.limit("600/hour")
async def worksheet(
    request: Request,
    response: Response,
    body: Worksheet,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.viewer))],
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await service.preview_worksheet(session, ctx, body)


@router.get("/scenarios")
@limiter.limit("600/hour")
async def scenarios(
    request: Request,
    response: Response,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.viewer))],
    session: Annotated[AsyncSession, Depends(get_db_session)],
    offset: int = Query(0, ge=0),
    limit: PageSize = 25,
):
    return {"scenarios": await service.scenarios(session, ctx, offset, limit)}


@router.get("/exceptions")
@limiter.limit("600/hour")
async def exceptions(
    request: Request,
    response: Response,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.viewer))],
    session: Annotated[AsyncSession, Depends(get_db_session)],
    offset: int = Query(0, ge=0),
    limit: PageSize = 25,
):
    rows = await service.scenarios(session, ctx, offset, limit, exceptions=True)
    return {
        "exceptions": rows,
        "blocked_on_page": sum(row["status"] == "hold" for row in rows),
        "open_on_page": sum(row["exception"]["state"] == "open" for row in rows),
        "corrections_on_page": sum(row["observed_corrections"] for row in rows),
    }


@router.post("/scenarios", status_code=201, dependencies=_WRITE)
@limiter.limit("120/hour")
async def create(
    request: Request,
    response: Response,
    body: Create,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.member))],
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await service.create(session, ctx, body)


@router.get("/scenarios/{scenario_id}")
@limiter.limit("600/hour")
async def detail(
    request: Request,
    response: Response,
    scenario_id: str,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.viewer))],
    session: Annotated[AsyncSession, Depends(get_db_session)],
    version: Version = None,
):
    return await service.detail(session, ctx, scenario_id, version)


@router.post("/scenarios/{scenario_id}/revisions", status_code=201, dependencies=_WRITE)
@limiter.limit("120/hour")
async def revise(
    request: Request,
    response: Response,
    scenario_id: str,
    body: Revision,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.member))],
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await service.revise(session, ctx, scenario_id, body)


@router.post("/scenarios/{scenario_id}/replay")
@limiter.limit("300/hour")
async def replay(
    request: Request,
    response: Response,
    scenario_id: str,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.viewer))],
    session: Annotated[AsyncSession, Depends(get_db_session)],
    version: Version = None,
):
    return await service.replay(session, ctx, scenario_id, version)


@router.post("/scenarios/{scenario_id}/reviews", dependencies=_WRITE)
@limiter.limit("120/hour")
async def review(
    request: Request,
    response: Response,
    scenario_id: str,
    body: Review,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.member))],
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await service.review(session, ctx, scenario_id, body)


@router.get("/scenarios/{scenario_id}/packet")
@limiter.limit("120/hour")
async def packet(
    request: Request,
    response: Response,
    scenario_id: str,
    ctx: Annotated[OrgAuthContext, Depends(require_org_role(OrgRole.viewer))],
    session: Annotated[AsyncSession, Depends(get_db_session)],
    version: Version = None,
    review_sha256: Annotated[str | None, Query(pattern="^[0-9a-f]{64}$")] = None,
):
    item = await service.detail(session, ctx, scenario_id, version)
    if item.get("quantity_kind"):
        raise HTTPException(409, "Quantity checks cannot produce review packets.")
    if review_sha256 and review_sha256 != item["review_sha256"]:
        raise HTTPException(409, "The recorded reviews changed. Reload before downloading.")
    if item["review_state"] in ("rejected", "lapsed"):
        raise HTTPException(409, "A review was rejected or lapsed. Start a fresh revision.")
    sector = item["report"]["sector"]
    if (
        item["stale"]
        or not sector.get("scope_eligible", True)
        or sector.get("process_review")
        or sector.get("reference_matches") is False
    ):
        raise HTTPException(409, "Scope is outside the trial or the reference has changed")
    response.headers["Content-Disposition"] = (
        f'attachment; filename="simulation-{item["id"]}-v{item["version"]}.json"'
    )
    return {"purpose": "Synthetic internal planning review only", **item}
