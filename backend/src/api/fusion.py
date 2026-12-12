"""Explicitly configured loopback-only Fusion pilot routes."""
from fastapi import APIRouter, Depends, File, Form, Request, Response, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession

from src.api.admission import admit_analysis
from src.auth.kill_switch import require_kill_switch_open
from src.auth.org_limits import enforce_org_limits
from src.auth.rate_limit import limiter
from src.auth.rbac import require_org_checker
from src.auth.require_api_key import AuthedUser
from src.auth.validation_caps import MeteredRoute, enforce_validation_caps
from src.db.engine import get_db_session
from src.services import fusion_exports

router = APIRouter(prefix="/fusion", tags=["Fusion experiment"], route_class=MeteredRoute,
                   dependencies=[Depends(require_kill_switch_open)])


@router.get("/policy")
async def policy(request: Request, response: Response, user: AuthedUser = Depends(require_org_checker),
                 session: AsyncSession = Depends(get_db_session)):
    response.headers["Cache-Control"] = "no-store"
    return await fusion_exports.policy(session, user, request)


@router.post("/exports")
@limiter.limit("60/hour;500/day")
async def export(request: Request, response: Response, file: UploadFile = File(...),
                 manifest: str = Form(..., max_length=4000), user: AuthedUser = Depends(require_org_checker),
                 session: AsyncSession = Depends(get_db_session), _org_limit=Depends(enforce_org_limits),
                 _validation_cap=Depends(enforce_validation_caps), _admission=Depends(admit_analysis)):
    response.headers["Cache-Control"] = "no-store"
    return await fusion_exports.export(session, request, user, file, manifest)


@router.get("/exports/{receipt_id}")
async def receipt(request: Request, response: Response, receipt_id: str, user: AuthedUser = Depends(require_org_checker),
                  session: AsyncSession = Depends(get_db_session)):
    response.headers["Cache-Control"] = "no-store"
    return await fusion_exports.receipt(session, request, user, receipt_id)
