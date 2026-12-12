"""Create a controlled identity once, then append requirement and authority records."""
from __future__ import annotations

import hashlib
import json
import os
from datetime import datetime, timedelta

from fastapi import HTTPException
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from ulid import ULID

from src.auth.rbac import OrgAuthContext
from src.costing.part_specs import normalize_part_specs
from src.db.models import Analysis, BatchItem, CostDecision, Membership, User
from src.db.usages import (
    PartUsage, RevisionArtifact, UsageCommand, UsageDesign, UsageGrant, UsageRequirements,
)
from src.services.audit_service import append_audit_entry
from src.services.part_context_service import normalize_buy_price, validate_context
from src.services.usage_access import (
    POLICY_VERSION, SEATS, lock_key, missing, now, permitted, principal, require_usage,
)


def digest(document: dict) -> str:
    try:
        raw = json.dumps(document, allow_nan=False, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
        if "\x00" in raw or "\\u0000" in raw:
            raise ValueError
        return hashlib.sha256(raw.encode()).hexdigest()
    except (ValueError, OverflowError):
        raise HTTPException(422, "Unsupported character or number")


async def command(session: AsyncSession, ctx: OrgAuthContext, operation: str, body: dict,
                  scope: str = "") -> tuple[UsageCommand, bool]:
    """Serialize duplicate commands. Replays always re-enter current access checks."""
    if os.getenv("USAGE_WRITES_FROZEN") == "1":
        raise HTTPException(503, "Usage changes are paused during recovery")
    if not ctx.org_id:
        raise missing()
    from src.services.usage_policy import mode, require_change_allowed

    if operation == "revoke" or (operation == "review" and body.get("action") == "withdraw"):
        await mode(session, ctx.org_id, lock=True)
    else:
        await require_change_allowed(session, ctx.org_id)
    fingerprint = digest({"operation": operation, "scope": scope, "body": body})
    key = body["command_id"]
    await lock_key(session, "command", ctx.org_id, key)
    receipt = await session.get(UsageCommand, (ctx.org_id, key))
    if receipt:
        if (receipt.actor, receipt.api_key_id, receipt.digest) != (ctx.user_id, ctx.api_key_id, fingerprint):
            raise HTTPException(409, "Command ID already used with different inputs")
        return receipt, True
    return UsageCommand(org_id=ctx.org_id, id=key, actor=ctx.user_id, api_key_id=ctx.api_key_id,
                        operation=operation, digest=fingerprint), False


async def record(session: AsyncSession, cmd: UsageCommand, usage_id: str, version: int, result_id: str) -> None:
    cmd.usage_id = usage_id
    cmd.version = version
    cmd.result_id = result_id
    session.add(cmd)
    await append_audit_entry(
        session, cmd.actor, f"usage.{cmd.operation}", "usage", usage_id,
        {"version": version, "receipt": cmd.id, "record": result_id, "key_id": cmd.api_key_id}, org_id=cmd.org_id)
    if cmd.operation in ("edit", "revoke"):
        await alert_owner(session, cmd.org_id, usage_id, cmd.actor, version)
    await session.flush()


async def alert_owner(session: AsyncSession, org: str, usage_id: str, actor: int | None, version: int,
                      *, kind="usage.review", reason="Requirements or authority changed.") -> None:
    from sqlalchemy import delete

    from src.db.models import NotificationRead
    from src.services.notification_service import emit_notification

    await lock_key(session, "usage-owner-alert", org, usage_id)
    notice = await emit_notification(
        session, org_id=org, actor_user_id=actor, kind=kind, source_type="usage", source_id=usage_id,
        severity="cond", dest="records", title="Recheck this usage before release",
        body=reason + " Inspect the current review status.", metadata={"version": version})
    await session.execute(delete(NotificationRead).where(NotificationRead.notification_id == notice.id))


async def next_requirements(session: AsyncSession, usage: PartUsage, author: int, fields: dict,
                            previous: dict | None = None) -> None:
    document = dict(previous or {})
    try:
        validate_context(fields)
        if "buy_price" in fields:
            price = normalize_buy_price(fields["buy_price"], source="you")
            if price:
                price.pop("updated_at")
                price.pop("run_id")
            fields["buy_price"] = price
        if "part_specs" in fields:
            fields["part_specs"] = normalize_part_specs(fields["part_specs"])
    except ValueError as exc:
        raise HTTPException(422, str(exc))
    for key, value in fields.items():
        if value is None:
            document.pop(key, None)
        else:
            document[key] = value
    if document.get("quality") and not document.get("quantity"):
        raise HTTPException(422, "A quality lot needs the quantity covered by the inspection")
    fabrication = document.get("fabrication")
    if document.get("demand_basis") == "bom":
        if document.get("annual_volume") is not None or not all(
                document.get(k) for k in ("parent_assembly", "units_per_parent", "bom_roots_per_year")):
            raise HTTPException(422, "BOM demand needs a parent, units per parent and roots per year only")
    elif document.get("bom_roots_per_year") is not None:
        raise HTTPException(422, "Assembly rollup requires a BOM demand basis")
    if fabrication and (fabrication["assembly_sha256"] != usage.mesh_hash or
                        fabrication["lot"] != document.get("quantity") or document.get("process") != "weldment_fab"):
        raise HTTPException(422, "Fabrication must match the assembly digest, route and lot")
    dates = [document.get(key) for key in ("valid_from", "valid_to")]
    if dates[0] and dates[1] and datetime.fromisoformat(dates[0]) >= datetime.fromisoformat(dates[1]):
        raise HTTPException(422, "Invalid requirement effectivity")
    if document.get("assignee"):
        await principal(session, usage.org_id, document["assignee"])
    if previous is not None and document == previous:
        raise HTTPException(409, "No requirement changed")
    usage.version += 1
    session.add(usage)
    await session.flush()
    session.add(UsageRequirements(org_id=usage.org_id, usage_id=usage.id, version=usage.version,
                                  digest=digest(document), document=document, author=author))
    await session.flush()


async def _design(session: AsyncSession, cmd: UsageCommand, data: dict, mesh_hash: str) -> UsageDesign:
    identity = {k: data[k] for k in ("source", "part_number", "revision", "iteration", "configuration")}
    await lock_key(session, "revision", cmd.org_id, digest(identity))
    design = await session.scalar(select(UsageDesign).filter_by(org_id=cmd.org_id, **identity))
    valid_from = data.get("valid_from")
    valid_to = data.get("valid_to")
    start = datetime.fromisoformat(valid_from) if valid_from else None
    end = datetime.fromisoformat(valid_to) if valid_to else None
    if design:
        if (design.evidence != data["evidence"] or design.lifecycle != data["lifecycle"]
                or (start and design.valid_from != start) or design.valid_to != end):
            raise HTTPException(409, "Design authority or effectivity differs from its registered revision")
    else:
        if end and end <= (start or now()):
            raise HTTPException(422, "Invalid design effectivity")
        design = UsageDesign(org_id=cmd.org_id, owner=cmd.actor, evidence=data["evidence"],
                             lifecycle=data["lifecycle"], valid_from=start or now(), valid_to=end, **identity)
        session.add(design)
        await session.flush()
    artifact = await session.scalar(select(RevisionArtifact).filter_by(
        org_id=cmd.org_id, design_id=design.id, representation=data["representation"]))
    if artifact is None:
        session.add(RevisionArtifact(org_id=cmd.org_id, design_id=design.id,
                    representation=data["representation"], mesh_hash=mesh_hash, units=data["units"]))
        await session.flush()
    elif artifact.mesh_hash != mesh_hash or artifact.units != data["units"]:
        raise HTTPException(409, "Revision already mapped to different bytes or units")
    return design


async def _mapping_owner(session: AsyncSession, ctx: OrgAuthContext, *, lock: bool) -> Membership:
    member, role, writable = await principal(session, ctx.org_id, ctx.user_id, ctx.api_key_id, lock=lock)
    if not writable or ctx.api_key_id or member.org_role != "admin" or role == "superadmin":
        raise HTTPException(403, "A customer administrator must map the design")
    return member


async def _check_source(session: AsyncSession, ctx: OrgAuthContext, mesh: str) -> bool:
    sources = (CostDecision.__table__, Analysis.__table__)
    if not await session.scalar(select(or_(*(select(t.c.id).where(
            t.c.org_id == ctx.org_id, t.c.mesh_hash == mesh).exists() for t in sources)))):
        raise missing()
    existing = (await session.scalars(select(PartUsage.id).where(
        PartUsage.org_id == ctx.org_id, PartUsage.mesh_hash == mesh, PartUsage.design_id.is_not(None)))).all()
    if existing:
        grants = await permitted(session, ctx)
        if not any("admin" in grants.get(uid, {}) for uid in existing):
            raise missing()
    return bool(existing)


async def impact(session: AsyncSession, ctx: OrgAuthContext, mesh: str) -> dict:
    await _mapping_owner(session, ctx, lock=False)
    controlled = await _check_source(session, ctx, mesh)
    counts = {}
    links = 0
    for name, model in (("analyses", Analysis), ("decisions", CostDecision)):
        c = model.__table__.c
        active = and_(c.is_public, c.share_short_id.is_not(None), c.share_revoked_at.is_(None),
                      or_(c.share_expires_at.is_(None), c.share_expires_at > now()))
        total, shared = (await session.execute(select(func.count(), func.count().filter(active)).where(
            c.org_id == ctx.org_id, c.mesh_hash == mesh))).one()
        counts[name] = total
        links += shared
    item, analysis, cost = BatchItem.__table__.c, Analysis.__table__.c, CostDecision.__table__.c
    batches = await session.scalar(select(func.count(item.batch_id.distinct())).where(
        item.org_id == ctx.org_id, or_(
            item.analysis_id.in_(select(analysis.id).where(analysis.org_id == ctx.org_id, analysis.mesh_hash == mesh)),
            item.cost_decision_id.in_(select(cost.id).where(cost.org_id == ctx.org_id, cost.mesh_hash == mesh)))))
    return {**counts, "controlled": controlled, "active_links": 0 if controlled else links,
            "affected_batches": batches,
            "warning": "Hash-only access, old links, batches and packets stop working. Copies already downloaded "
                       "cannot be recalled. Assign readers and reviewers for each usage."}


async def create_usage(session: AsyncSession, ctx: OrgAuthContext, body: dict) -> str:
    member = await _mapping_owner(session, ctx, lock=True)
    cmd, replay = await command(session, ctx, "create", body)
    if replay:
        await require_usage(session, ctx, cmd.usage_id)
        return cmd.usage_id
    mesh = body["mesh_hash"]
    await lock_key(session, "mesh", cmd.org_id, mesh)
    await _check_source(session, ctx, mesh)
    design = await _design(session, cmd, body["design"], mesh)
    keys = {k: body[k] for k in ("program", "site", "occurrence", "duty", "variant")}
    if await session.scalar(select(PartUsage.id).filter_by(org_id=cmd.org_id, design_id=design.id, **keys)):
        raise HTTPException(409, "Usage already mapped")
    usage = PartUsage(id=str(ULID()), org_id=cmd.org_id, owner=cmd.actor, mesh_hash=mesh, design_id=design.id,
                      representation=body["design"]["representation"], version=0, active=True, **keys)
    await next_requirements(session, usage, cmd.actor, dict(body["requirements"]))
    for action in ("read", "write", "admin"):
        session.add(UsageGrant(org_id=cmd.org_id, usage_id=usage.id, user_id=cmd.actor, membership_id=member.id,
                    api_key_id=0, grantor=cmd.actor, action=action, policy_version=POLICY_VERSION,
                    reason="Design mapping owner", valid_from=now()))
    await record(session, cmd, usage.id, usage.version, usage.id)
    return usage.id


async def edit_usage(session: AsyncSession, ctx: OrgAuthContext, usage_id: str, body: dict) -> None:
    cmd, replay = await command(session, ctx, "edit", body, usage_id)
    item = await require_usage(session, ctx, usage_id, "write",
                               None if replay else body["expected_version"], lock=True)
    if replay:
        return
    usage = await session.get(PartUsage, (cmd.org_id, usage_id))
    if not usage:
        raise missing()
    await next_requirements(session, usage, cmd.actor, dict(body["requirements"]), item["requirements"])
    await record(session, cmd, usage.id, usage.version, usage.id)


def grant_data(grant: UsageGrant) -> dict:
    return {field: getattr(grant, field) for field in (
        "id", "user_id", "api_key_id", "action", "grantor", "valid_from", "expires_at",
        "policy_version", "reason", "revoked_at", "revoked_by", "revoke_reason")}


async def grant_action(session: AsyncSession, ctx: OrgAuthContext, usage_id: str, body: dict,
                       revoke_id: str | None = None) -> dict:
    cmd, replay = await command(session, ctx, "revoke" if revoke_id else "grant", body, usage_id + (revoke_id or ""))
    item = await require_usage(session, ctx, usage_id, "admin",
                               None if replay else body["expected_version"], lock=True)
    if replay or revoke_id:
        grant = await session.get(UsageGrant, (cmd.org_id, cmd.result_id if replay else revoke_id))
        if not grant or grant.usage_id != usage_id:
            raise missing()
        if replay:
            return grant_data(grant)
        if grant.user_id == ctx.user_id and not grant.api_key_id and grant.action in ("admin", "read"):
            raise HTTPException(409, "Have another administrator remove your access")
        if grant.revoked_at:
            raise HTTPException(409, "Permission already revoked")
        grant.revoked_at, grant.revoked_by, grant.revoke_reason = now(), ctx.user_id, body["reason"]
    else:
        user_id, key_id, action = body["user_id"], body.get("api_key_id") or 0, body["action"]
        member, role, writable = await principal(session, cmd.org_id, user_id, key_id, lock=True)
        if ((action == "admin" and (member.org_role != "admin" or role == "superadmin"))
                or (action != "read" and not writable) or (key_id and action in ("admin", *SEATS))):
            raise HTTPException(403, "Subject is ineligible for this permission")
        start = datetime.fromisoformat(body["valid_from"]) if body.get("valid_from") else now()
        end = datetime.fromisoformat(body["expires_at"]) if body.get("expires_at") else None
        if end and (end <= start or end <= now()):
            raise HTTPException(422, "Invalid grant period")
        if role == "superadmin" and (not end or end > now() + timedelta(hours=24) or action != "read"):
            raise HTTPException(403, "Staff access is read-only and limited to 24 hours")
        if action in SEATS:
            from src.services.tenant_controls import governance

            policy = await governance(session, cmd.org_id)
            if action in policy["admin_seats"] and member.org_role != "admin":
                raise HTTPException(403, "This seat requires an administrator")
            if end and end > start + timedelta(days=policy["max_delegation_days"]):
                raise HTTPException(422, "Delegation exceeds the configured period")
            if policy["separate_grantor"] and cmd.actor in (user_id, item["owner"], item["author"]):
                raise HTTPException(403, "Grantor must be independent")
        if action in SEATS and (not end or user_id in (item["author"], item["owner"])):
            raise HTTPException(403, "Choose an independent reviewer and a delegation end date")
        overlap = select(UsageGrant).filter_by(
            org_id=cmd.org_id, usage_id=usage_id, membership_id=member.id, user_id=user_id,
            api_key_id=key_id, action=action, revoked_at=None
        ).where(or_(UsageGrant.expires_at.is_(None), UsageGrant.expires_at > start))
        if end:
            overlap = overlap.where(UsageGrant.valid_from < end)
        if await session.scalar(overlap):
            raise HTTPException(409, "Overlapping permission")
        grant = UsageGrant(org_id=cmd.org_id, usage_id=usage_id, user_id=user_id, membership_id=member.id,
                           api_key_id=key_id, action=action, grantor=ctx.user_id, policy_version=POLICY_VERSION,
                           valid_from=start, expires_at=end, reason=body["reason"])
        session.add(grant)
        await session.flush()
    await record(session, cmd, usage_id, item["version"], grant.id)
    return grant_data(grant)


async def members(session: AsyncSession, ctx: OrgAuthContext, usage_id: str) -> dict:
    await require_usage(session, ctx, usage_id, "admin")
    rows = await session.execute(select(User.id, User.full_name, Membership.org_role).join(
        Membership, and_(Membership.user_id == User.id, Membership.org_id == ctx.org_id)
    ).where(User.is_active.is_(True)).order_by(User.id))
    return {"items": [{"user_id": uid, "label": label or f"Member {uid}", "role": role}
                      for uid, label, role in rows]}
