"""Internal dimensional exceptions. All responses are private and usage bound."""
from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel, ConfigDict, StringConstraints, field_validator

from src.api.admission import admit_analysis
from src.api.usages import Command, Name
from src.auth.kill_switch import require_kill_switch_open
from src.auth.rate_limit import limiter
from src.auth.rbac import OrgAuthContext, OrgRole, require_org_role, require_org_writer
from src.db.engine import get_db_session
from src.services import engineering_cases as service


def private(response: Response):
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(prefix="/engineering", tags=["Engineering"], dependencies=[Depends(private)])
Positive = Annotated[str, StringConstraints(pattern=r"^(?:0|[1-9][0-9]{0,6})(?:\.[0-9]{1,6})?$")]


class Rule(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    limit: Positive
    uncertainty: Positive
    axis: Literal["X", "Y", "Z"]
    unit: Literal["mm", "inch"]
    reference: Name

    @field_validator("limit", "uncertainty")
    @classmethod
    def positive(cls, value: str):
        if not value.strip("0."):
            raise ValueError("Enter a positive dimension.")
        return value


class Check(Command):
    expected_latest: Name | None
    rule: Rule


class Assignment(Command):
    grant_id: Name


@router.get("/{usage_id}")
@limiter.limit("240/hour")
async def history(request: Request, response: Response, usage_id: str, before: int | None = Query(None, ge=1),
                  ctx: OrgAuthContext = Depends(require_org_role(OrgRole.viewer)), session=Depends(get_db_session)):
    return await service.details(session, ctx, usage_id, before)


@router.post("/{usage_id}/checks", status_code=201, dependencies=[Depends(require_org_writer),
                                                                Depends(require_kill_switch_open)])
@limiter.limit("60/hour")
async def check(request: Request, response: Response, usage_id: str, body: Check,
                ctx: OrgAuthContext = Depends(require_org_role(OrgRole.member)), session=Depends(get_db_session),
                _admission=Depends(admit_analysis)):
    return await service.measure(session, ctx, usage_id, body.model_dump(mode="json"))


@router.post("/{usage_id}/assign", dependencies=[Depends(require_org_writer)])
@limiter.limit("120/hour")
async def assign(request: Request, response: Response, usage_id: str, body: Assignment,
                 ctx: OrgAuthContext = Depends(require_org_role(OrgRole.member)), session=Depends(get_db_session)):
    return await service.assign(session, ctx, usage_id, body.model_dump(mode="json"))


@router.get("/{usage_id}/checks/{check_id}/bodies/{body_id}.glb", dependencies=[Depends(require_kill_switch_open)])
@limiter.limit("120/hour")
async def body(request: Request, usage_id: str, check_id: str, body_id: str, expected_version: int = Query(ge=1),
               ctx: OrgAuthContext = Depends(require_org_role(OrgRole.viewer)), session=Depends(get_db_session),
               _admission=Depends(admit_analysis)):
    data = await service.isolated(session, ctx, usage_id, check_id, body_id, expected_version)
    return Response(data, media_type="model/gltf-binary",
                    headers={"Cache-Control": "private, no-store", "X-Mesh-Face-Hash": body_id})


@router.get("/{usage_id}/checks/{check_id}/calculation.json")
@limiter.limit("120/hour")
async def calculation(request: Request, usage_id: str, check_id: str,
                      ctx: OrgAuthContext = Depends(require_org_role(OrgRole.viewer)), session=Depends(get_db_session)):
    import json

    record = await service.export_record(session, ctx, usage_id, check_id)
    return Response(json.dumps(record, allow_nan=False, sort_keys=True, ensure_ascii=False),
                    media_type="application/json", headers={
                        "Cache-Control": "private, no-store",
                        "Content-Disposition": f'attachment; filename="engineering-{record["sha256"]}.json"',
                    })
