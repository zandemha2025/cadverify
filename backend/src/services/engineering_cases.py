"""Scoped measurements and reviewer assignments. Never mutates a decision or grants authority."""
from __future__ import annotations

from fastapi import HTTPException
from sqlalchemy import select
from ulid import ULID

from src import __version__
from src.db.engineering import EngineeringCheck
from src.db.models import User
from src.db.usages import PartUsage, UsageDesign, UsageGrant
from src.services import engineering_geometry as geometry
from src.services import usage_service
from src.services.tenant_controls import authorized_event
from src.services.usage_access import live_grants, missing, now, permitted, read_usage_artifact, require_usage


def _history(org_id, usage_id):
    return select(EngineeringCheck).filter_by(org_id=org_id, usage_id=usage_id).order_by(EngineeringCheck.sequence.desc())


def _result(check, usage, latest):
    current = bool(usage["active"] and check.id == latest and check.usage_version == usage["version"]
                   and check.snapshot["requirements_hash"] == usage["requirements_hash"]
                   and check.snapshot["mesh_hash"] == usage["mesh_hash"] and check.snapshot["duty"] == usage["duty"])
    if usage_service.digest(check.snapshot) != check.sha256:
        raise HTTPException(409, "The saved calculation no longer matches its digest.")
    return {"id": check.id, "current": current, "sequence": check.sequence, "created_at": check.created_at,
            "sha256": check.sha256, "snapshot": check.snapshot, "replayed": geometry.replay(check.snapshot, check.sha256)}


async def _reviewers(session, ctx, usage, *, lock=False):
    if not usage["active"] or not {"admin", "write"} <= set(usage["permissions"]):
        return []
    grants = select(UsageGrant, User.full_name).join(User, User.id == UsageGrant.user_id).where(
        UsageGrant.org_id == ctx.org_id, UsageGrant.usage_id == usage["id"], UsageGrant.api_key_id == 0,
        UsageGrant.action == "engineering", UsageGrant.user_id.notin_([ctx.user_id, usage["owner"], usage["author"]]),
        *live_grants(now()), User.is_active.is_(True), User.role != "superadmin").order_by(User.id)
    result = []
    for seat, label in await session.execute(grants):
        candidate = ctx.model_copy(update={"user_id": seat.user_id, "api_key_id": 0})
        try:
            actions = await permitted(session, candidate, usage_id=usage["id"], lock=lock)
        except HTTPException as exc:
            if exc.status_code == 404:
                continue
            raise
        if actions.get(usage["id"], {}).get("engineering") is seat:
            result.append({"grant_id": seat.id, "user_id": seat.user_id, "label": label or f"Member {seat.user_id}",
                           "expires_at": seat.expires_at})
    return result


async def details(session, ctx, usage_id, before=None):
    usage = await require_usage(session, ctx, usage_id)
    permitted_ids = list(await permitted(session, ctx))
    design = usage["design"]
    options = select(PartUsage.id, UsageDesign.revision, UsageDesign.iteration, PartUsage.version).join(
        UsageDesign, UsageDesign.id == PartUsage.design_id).where(
        PartUsage.org_id == ctx.org_id, UsageDesign.org_id == ctx.org_id, PartUsage.id.in_(permitted_ids),
        PartUsage.id != usage_id, UsageDesign.part_number == design["part_number"], UsageDesign.source == design["source"],
        UsageDesign.configuration == design["configuration"], PartUsage.site == usage["site"],
        PartUsage.program == usage["program"], PartUsage.occurrence == usage["occurrence"],
        PartUsage.variant == usage["variant"]).order_by(UsageDesign.revision, UsageDesign.iteration, PartUsage.id)
    choices = [dict(x) for x in (await session.execute(options)).mappings()]
    query = _history(ctx.org_id, usage_id)
    latest = await session.scalar(query.limit(1))
    if before:
        query = query.where(EngineeringCheck.sequence < before)
    rows = list(await session.scalars(query.limit(11)))
    return {"checks": [_result(r, usage, latest.id if latest else None) for r in rows[:10]],
            "before": rows[9].sequence if len(rows) > 10 else None,
            "reviewers": await _reviewers(session, ctx, usage), "alternatives": choices}


async def assign(session, ctx, usage_id, body):
    command, duplicate = await usage_service.command(session, ctx, "assign_engineer", body, usage_id)
    usage = await require_usage(session, ctx, usage_id, "admin", None if duplicate else body["expected_version"], lock=True)
    await require_usage(session, ctx, usage_id, "write")
    if duplicate:
        return usage
    candidates = await _reviewers(session, ctx, usage, lock=True)
    seat = next((r for r in candidates if r["grant_id"] == body["grant_id"]), None)
    if not seat:
        raise HTTPException(409, "Choose an independent engineering reviewer with active read access.")
    target = await session.get(PartUsage, (ctx.org_id, usage_id))
    await usage_service.next_requirements(session, target, ctx.user_id, {"assignee": seat["user_id"]},
                                          usage["requirements"])
    await usage_service.record(session, command, usage_id, target.version, seat["grant_id"])
    await usage_service.alert_owner(session, ctx.org_id, usage_id, ctx.user_id, target.version)
    return await require_usage(session, ctx, usage_id)


async def _pending(session, ctx, uid, request):
    cmd, duplicate = await usage_service.command(session, ctx, "engineering", request, uid)
    usage = await require_usage(session, ctx, uid, "write", None if duplicate else request["expected_version"], lock=True)
    last = await session.scalar(_history(ctx.org_id, uid).limit(1))
    if duplicate:
        found = await session.get(EngineeringCheck, (ctx.org_id, cmd.result_id))
        if not found or not last or found.usage_id != uid:
            raise missing()
        return cmd, usage, last, _result(found, usage, last.id)
    if request["expected_latest"] != (last.id if last else None):
        raise HTTPException(409, "An engineer has already saved another calculation. Refresh before checking.")
    return cmd, usage, last, None


async def measure(session, ctx, uid, request):
    _, before, _, prior = await _pending(session, ctx, uid, request)
    if prior:
        return prior
    data, suffix = await read_usage_artifact(session, ctx, uid, before["version"])
    await session.commit()
    result, _ = await geometry.inspect_geometry(data, suffix, before["design"]["units"], request["rule"])
    cmd, usage, latest, prior = await _pending(session, ctx, uid, request)
    if prior:
        return prior
    frozen = ("mesh_hash", "version", "requirements_hash", "design", "duty")
    if any(usage[k] != before[k] for k in frozen):
        raise HTTPException(409, "The use changed during measurement.")
    snapshot = {**{k: usage[k] for k in frozen}, "usage_id": uid, "format": suffix, "engine": __version__,
                "method": geometry.VERSION, "limitations": geometry.LIMITATIONS,
                "assignee": usage["assignee"], "actor": ctx.user_id,
                "environment": usage["requirements"].get("service_environment", {}),
                "rule": request["rule"], **result}
    row = EngineeringCheck(org_id=ctx.org_id, id=str(ULID()), usage_id=uid, usage_version=usage["version"],
                           actor=ctx.user_id, snapshot=snapshot, sha256=usage_service.digest(snapshot),
                           sequence=latest.sequence + 1 if latest else 1)
    session.add(row)
    await usage_service.record(session, cmd, uid, usage["version"], row.id)
    await session.flush()
    return _result(row, usage, row.id)


async def isolated(session, ctx, uid, check_id, body_id, version):
    usage = await require_usage(session, ctx, uid, expected_version=version, lock=True)
    row = await session.scalar(_history(ctx.org_id, uid).limit(1))
    if not row or check_id != row.id or not _result(row, usage, row.id)["current"]:
        raise HTTPException(409, "Only a current calculation can display an isolated body.")
    snap = row.snapshot
    if not any(b["id"] == body_id for b in snap["bodies"]):
        raise missing()
    data, suffix = await read_usage_artifact(session, ctx, uid, version)
    await session.commit()
    result, glb = await geometry.inspect_geometry(data, suffix, snap["design"]["units"], snap["rule"], isolate=body_id)
    fresh = await require_usage(session, ctx, uid, expected_version=version, lock=True)
    current = await session.scalar(_history(ctx.org_id, uid).limit(1))
    if (not current or current.id != check_id or not _result(current, fresh, check_id)["current"]
            or not glb or result["bodies"] != snap["bodies"]):
        raise HTTPException(409, "This geometry no longer reproduces the saved measurement.")
    await authorized_event(session, ctx.org_id, ctx.user_id, "engineering.preview", uid, revision=version)
    return glb


async def export_record(session, ctx, uid, check_id):
    usage = await require_usage(session, ctx, uid, lock=True)
    row = await session.get(EngineeringCheck, (ctx.org_id, check_id))
    if not row or row.usage_id != uid:
        raise missing()
    if usage_service.digest(row.snapshot) != row.sha256:
        raise HTTPException(409, "The saved calculation no longer matches its digest.")
    await authorized_event(session, ctx.org_id, ctx.user_id, "engineering.download", uid, revision=usage["version"],
                           actor_type="key" if ctx.api_key_id else "user")
    return {"snapshot": row.snapshot, "sha256": row.sha256}
