"""Local Fusion experiment. No credentials, external origins, demand or release writes."""
from __future__ import annotations

import hashlib
import json
import os
import re
from typing import Annotated, Literal
from urllib.parse import urlsplit

from fastapi import HTTPException
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StrictInt, StringConstraints, ValidationError
from sqlalchemy import select

from src.db.fusion_exports import FusionExport
from src.db.models import Analysis, CostDecision
from src.services import usage_access
from src.services.cost_decision_service import cost_persist_enabled
from src.services.tenant_controls import authorized_event, governance

Name = Annotated[str, StringConstraints(min_length=1, max_length=384, pattern=r"^[^\s\x00-\x1f]+$")]
Digest = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]
Revision = Annotated[StrictInt, Field(gt=0, le=2_147_483_647)]
Label = Annotated[str, StringConstraints(min_length=1, max_length=112, pattern=r'^[^<>:"|?*/\\\x00-\x1f]+$')]
SAMPLE_LIMIT = 5 * 1024 * 1024


class Site(BaseModel):
    model_config = ConfigDict(extra="forbid")
    site_id: Name
    host_versions: list[Name] = Field(min_length=1)
    api_origin: str
    web_origin: str
    expires_at: AwareDatetime


class Manifest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    policy_sha256: Digest
    document_id: Name
    revision: Revision
    latest_revision: Revision
    version_id: Name
    host_version: Name
    label: Label
    exported_units: Literal["mm"]
    artifact_sha256: Digest
    quantities: list[Annotated[StrictInt, Field(gt=0, le=1_000_000)]] = Field(min_length=1, max_length=10)
    material_class: Literal["polymer", "aluminum", "steel", "stainless", "titanium"]


def refused():
    return HTTPException(403, "Fusion requires an approved local test site and an active read-write key.")


def local_origin(origin):
    parsed = urlsplit(origin)
    return (parsed.port and parsed.port > 0 and origin == f"http://127.0.0.1:{parsed.port}")


async def policy(session, user, request):
    org = user.org_id
    if (not org or not user.api_key_id or user.scope != "read_write" or user.role == "superadmin"
            or not cost_persist_enabled() or not request.client or request.client.host != "127.0.0.1"
            or any(k in request.headers for k in ("forwarded", "x-forwarded-for", "x-forwarded-host"))):
        raise refused()
    try:
        site = Site.model_validate(json.loads(os.getenv("FUSION_TEST_SITES", "{}"))[org])
        if (site.expires_at <= usage_access.now() or not local_origin(site.api_origin)
                or not local_origin(site.web_origin) or str(request.base_url) != site.api_origin + "/"
                or request.scope.get("server") != ("127.0.0.1", urlsplit(site.api_origin).port)):
            raise refused()
    except (TypeError, ValueError, KeyError):
        raise refused() from None
    _, _, can_write = await usage_access.principal(session, org, user.user_id, user.api_key_id)
    if not can_write or (await governance(session, org))["incident_hold"]:
        raise refused()
    allowed = site.model_dump(mode="json")
    fingerprint = hashlib.sha256(json.dumps([org, allowed], sort_keys=True).encode()).hexdigest()
    return {**allowed, "policy_sha256": fingerprint, "mode": "local_experiment"}


def parse(raw: str, data: bytes, site):
    try:
        source = Manifest.model_validate_json(raw)
    except ValidationError:
        raise HTTPException(422, "Check the Fusion source, saved revision, label, units and quantities.") from None
    if (source.host_version not in site["host_versions"] or source.policy_sha256 != site["policy_sha256"]
            or source.revision != source.latest_revision):
        raise HTTPException(409, "Reopen the latest saved revision under the current site policy.")
    if (source.label != source.label.strip(" .") or source.quantities != sorted(set(source.quantities))
            or source.artifact_sha256 != hashlib.sha256(data).hexdigest()):
        raise HTTPException(422, "Check the display label, quantities and STEP checksum.")
    if not data.lstrip().startswith(b"ISO-10303-21;"):
        raise HTTPException(422, "Expected a STEP export.")
    dimensions = [block for block in data.upper().split(b";") if b"LENGTH_UNIT" in block]
    if not dimensions or any(
        b"CONVERSION_BASED_UNIT" in part or part.count(b"LENGTH_UNIT") != 1
        or not re.search(rb"SI_UNIT\s*\(\s*\.MILLI\.\s*,\s*\.METRE\.\s*\)", part)
        for part in dimensions
    ):
        raise HTTPException(422, "Only a STEP export declaring unambiguous millimetre units is supported.")
    return source


async def current(session, user, site, source, *, lock=False):
    if lock:
        await usage_access.lock_key(session, "fusion", user.org_id, site["site_id"], source.document_id)
    if await usage_access.is_controlled(session, user.org_id, source.artifact_sha256):
        raise HTTPException(409, "Use the controlled source and review workflow for this part.")
    query = select(FusionExport).filter_by(
        org_id=user.org_id, site_id=site["site_id"], document_id=source.document_id)
    latest = await session.scalar(query.order_by(FusionExport.revision.desc()).limit(1))
    if latest:
        if latest.revision > source.revision or latest.actor_id != user.user_id:
            raise HTTPException(409, "This document cannot be imported at that revision by this account.")
        if latest.revision == source.revision:
            if latest.manifest != source.model_dump():
                raise HTTPException(409, "The saved revision has different bytes or declarations.")
            return latest
        if await session.scalar(query.filter_by(version_id=source.version_id)):
            raise HTTPException(409, "Upload a distinct saved version for a newer revision.")
    return None


async def read(session, user, site, row):
    source = Manifest.model_validate(row.manifest)
    if (site["policy_sha256"] != source.policy_sha256 or source.host_version not in site["host_versions"]
            or await current(session, user, site, source) is not row):
        raise HTTPException(409, "This receipt is no longer current.")
    ids = dict(user_id=user.user_id, org_id=user.org_id, mesh_hash=source.artifact_sha256)
    decision = await session.scalar(select(CostDecision).filter_by(id=row.decision_id, **ids))
    analysis = await session.scalar(select(Analysis).filter_by(id=row.analysis_id, **ids))
    if not decision or decision.stale_at or decision.filename != source.label + ".step" or not analysis:
        raise HTTPException(409, "The saved analysis or decision is stale or unavailable.")
    receipt = {**row.manifest, "id": row.id, "site_id": row.site_id, "demand_created": False,
               "browser_url": f"{site['web_origin']}/app/parts/records/{decision.ulid}"}
    return {"receipt": receipt, "validation": analysis.result_json,
            "cost": {**decision.result_json, "saved": {"id": decision.ulid}}}


async def export(session, request, user, file, manifest):
    from src.api.routes import _read_capped, _run_cost_decision, refuse_over_memory_budget
    from src.services.analysis_service import AnalysisRun, run_analysis

    site = await policy(session, user, request)
    if file.size is None or file.size > SAMPLE_LIMIT:
        raise HTTPException(413, "Use a saved Fusion sample no larger than 5 MiB.")
    data = await _read_capped(file)
    if len(data) != file.size:
        raise HTTPException(422, "The received sample size differs from its upload.")
    source = parse(manifest, data, site)
    row = await current(session, user, site, source)
    if row:
        return await read(session, user, site, row)
    name = source.label + ".step"
    refuse_over_memory_budget(data, name)
    run = await run_analysis(data, name, None, None, user, session, org_id=user.org_id, return_persisted_id=True)
    if not isinstance(run, AnalysisRun) or not run.analysis_id:
        raise HTTPException(409, "A saved analysis is required before linking the export.")
    # A concurrent check can hold compute capacity while waiting for this analysis row.
    # Finish the analysis transaction before asking for the separate costing reservation.
    await session.commit()
    await file.seek(0)
    file.filename = name
    cost = await _run_cost_decision(file=file, qty=",".join(map(str, source.quantities)), region=None,
                                    cavities=1, complexity="moderate", material_class=source.material_class,
                                    user=user, org_id=user.org_id, session=session)
    concurrent = await current(session, user, site, source, lock=True)
    if concurrent:
        receipt_id = concurrent.id
        await session.rollback()
        return await receipt(session, request, user, receipt_id, include_result=True)
    if site != await policy(session, user, request):
        raise HTTPException(409, "Site policy changed during processing.")
    decision = await session.scalar(select(CostDecision).filter_by(
        user_id=user.user_id, org_id=user.org_id, mesh_hash=source.artifact_sha256,
        ulid=(cost.get("saved") or {}).get("id")))
    if not decision or decision.filename != name:
        raise HTTPException(409, "Check could not retain its browser record. No receipt was issued.")
    row = FusionExport(org_id=user.org_id, actor_id=user.user_id, site_id=site["site_id"],
                       document_id=source.document_id, revision=source.revision, version_id=source.version_id,
                       manifest=source.model_dump(), analysis_id=run.analysis_id, decision_id=decision.id)
    session.add(row)
    await session.flush()
    await authorized_event(session, user.org_id, user.user_id, "fusion.export", row.id,
                           actor_type="key", revision=source.revision)
    return await read(session, user, site, row)


async def receipt(session, request, user, receipt_id, *, include_result=False):
    site = await policy(session, user, request)
    row = await session.scalar(select(FusionExport).filter_by(
        org_id=user.org_id, actor_id=user.user_id, site_id=site["site_id"], id=receipt_id))
    if not row:
        raise HTTPException(404, "Receipt unavailable.")
    result = await read(session, user, site, row)
    return result if include_result else result["receipt"]
