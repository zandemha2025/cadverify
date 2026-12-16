"""One authorization boundary for usage reads, changes, planning and release."""
from __future__ import annotations

import hashlib
from collections.abc import Iterable
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import HTTPException
from sqlalchemy import BigInteger, DateTime, and_, func, or_, select, text, true
from sqlalchemy.orm import aliased
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.rbac import OrgAuthContext
from src.db.models import ApiKey, Membership, User
from src.db.usages import PartUsage, RevisionArtifact, UsageDesign, UsageGrant, UsageRequirements

SEATS = ("engineering", "quality", "purchasing")
POLICY_VERSION = 1


def now() -> datetime:
    return datetime.now(timezone.utc)


def missing() -> HTTPException:
    return HTTPException(404, "Usage not found")


async def lock_key(session: AsyncSession, *parts: str) -> None:
    """Serialize a new identity or command before its first row exists."""
    await session.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 0))"),
                          {"k": "\x1f".join(parts)})


async def is_controlled_many(session: AsyncSession, org_id: str, mesh_hashes: Iterable[str]) -> set[str]:
    hashes = {h.lower() for h in mesh_hashes if h}
    if not hashes:
        return set()
    return set(await session.scalars(select(PartUsage.mesh_hash).where(
        PartUsage.org_id == org_id, PartUsage.mesh_hash.in_(hashes), PartUsage.design_id.is_not(None)
    ).distinct()))


async def is_controlled(session: AsyncSession, org_id: str, mesh_hash: str) -> bool:
    # Inactive and withdrawn usages still protect their files.
    return bool(await is_controlled_many(session, org_id, [mesh_hash]))


async def principal(session: AsyncSession, org_id: str | None, user_id: int, key_id: int = 0,
                    *, lock: bool = False) -> tuple[Membership, str, bool]:
    q = select(Membership, User.role).join(User, User.id == Membership.user_id).where(
        Membership.org_id == org_id, Membership.user_id == user_id, User.is_active.is_(True))
    record = (await session.execute(q.with_for_update(read=True) if lock else q)).one_or_none()
    if not record:
        raise missing()
    member, role = record
    writable = member.org_role in ("admin", "member") and role in ("admin", "analyst", "superadmin")
    if key_id:
        key_query = select(ApiKey).where(
            ApiKey.id == key_id, ApiKey.user_id == user_id, ApiKey.org_id == org_id,
            ApiKey.revoked_at.is_(None), or_(ApiKey.expires_at.is_(None), ApiKey.expires_at > now()))
        key = await session.scalar(key_query.with_for_update(read=True) if lock else key_query)
        if not key:
            raise missing()
        from src.services.tenant_controls import policy_for

        policy = await policy_for(session, key.org_id)
        days = policy.profile.get("max_key_days") if policy else None
        if days and (not key.scope or not key.expires_at or
                     key.expires_at > key.created_at + timedelta(days=days, seconds=1)):
            raise missing()
        writable = writable and key.scope == "read_write"
    return member, role, writable


def live_grants(instant: datetime):
    return (UsageGrant.revoked_at.is_(None), UsageGrant.valid_from <= instant,
            or_(UsageGrant.expires_at.is_(None), UsageGrant.expires_at > instant),
            UsageGrant.policy_version == POLICY_VERSION)


async def _accessible_grants(session: AsyncSession, ctx: OrgAuthContext, *, lock: bool = False):
    member, role, writable = await principal(session, ctx.org_id, ctx.user_id, ctx.api_key_id, lock=lock)
    query = select(UsageGrant).where(
        UsageGrant.org_id == ctx.org_id, UsageGrant.user_id == ctx.user_id,
        UsageGrant.membership_id == member.id, UsageGrant.api_key_id == ctx.api_key_id,
        *live_grants(now()))
    if role == "superadmin":
        query = query.where(UsageGrant.expires_at.is_not(None))
    if ctx.api_key_id:
        query = query.where(UsageGrant.action.in_(("read", "write", "release")))
    if not writable:
        query = query.where(UsageGrant.action == "read")
    if member.org_role != "admin" or role == "superadmin":
        query = query.where(UsageGrant.action != "admin")
    return query


async def permitted(session: AsyncSession, ctx: OrgAuthContext, *, usage_id: str | None = None,
                    lock: bool = False) -> dict[str, dict[str, UsageGrant]]:
    query = await _accessible_grants(session, ctx, lock=lock)
    if usage_id is not None:
        query = query.where(UsageGrant.usage_id == usage_id)
    grants: dict[str, dict[str, UsageGrant]] = {}
    ambiguous: set[tuple[str, str]] = set()
    for grant in await session.scalars(query):
        actions = grants.setdefault(grant.usage_id, {})
        if grant.action in actions:
            ambiguous.add((grant.usage_id, grant.action))
        actions[grant.action] = grant
    for scope, action in ambiguous:
        del grants[scope][action]
    return {scope: actions for scope, actions in grants.items() if "read" in actions}


async def queue_permissions(session: AsyncSession, ctx: OrgAuthContext, role: str | None):
    """As in permitted(), ambiguous actions confer no rights. Page in SQL before loading any rows."""
    allowed = await _accessible_grants(session, ctx)
    # Correlate with the indexed use. A newly imported tenant can have thousands
    # of grants before PostgreSQL's statistics include even one of them.
    scopes = (allowed.with_only_columns(UsageGrant.action, func.min(UsageGrant.expires_at).label("expires_at"))
              .where(UsageGrant.usage_id == PartUsage.id).correlate(PartUsage)
              .group_by(UsageGrant.action).having(func.count() == 1).subquery())
    actions = (select(func.array_agg(scopes.c.action).label("permissions"),
                      func.min(scopes.c.expires_at).label("permissions_change_at"))
               .having(func.bool_or(scopes.c.action == "read")))
    if role:
        actions = actions.having(func.bool_or(scopes.c.action == role))
    return actions.lateral()


def current_requirements():
    # The composite key identifies a single version. Correlate all three columns
    # even when this tenant is too recent to appear in the planner's estimates.
    head = (select(UsageRequirements).where(
        UsageRequirements.org_id == PartUsage.org_id,
        UsageRequirements.usage_id == PartUsage.id,
        UsageRequirements.version == PartUsage.version,
    ).correlate(PartUsage).limit(1).lateral())
    return aliased(UsageRequirements, head)


def effective_usage(revision):
    """Test both date ranges at a single instant, also when counting uncalculated uses."""
    instant = func.statement_timestamp()
    start = revision.document["valid_from"].astext.cast(DateTime(timezone=True))
    end = revision.document["valid_to"].astext.cast(DateTime(timezone=True))
    return and_(PartUsage.active, UsageDesign.valid_from <= instant,
                or_(UsageDesign.valid_to.is_(None), UsageDesign.valid_to > instant),
                or_(start.is_(None), start <= instant), or_(end.is_(None), end > instant))


def usage_rows(org_id: str | None, revision=None):
    if revision is None:
        revision = current_requirements()
    assignee = aliased(User)
    return (select(PartUsage, UsageDesign, RevisionArtifact, revision, User.full_name, assignee.full_name,
                   effective_usage(revision).label("effective"))
            .join(UsageDesign, and_(UsageDesign.org_id == PartUsage.org_id, UsageDesign.id == PartUsage.design_id))
            .join(RevisionArtifact, and_(RevisionArtifact.org_id == PartUsage.org_id,
                  RevisionArtifact.design_id == PartUsage.design_id, RevisionArtifact.mesh_hash == PartUsage.mesh_hash,
                  RevisionArtifact.representation == PartUsage.representation))
            .join(revision, true())
            .outerjoin(User, User.id == PartUsage.owner)
            .outerjoin(assignee, assignee.id == revision.document["assignee"].astext.cast(BigInteger))
            .where(PartUsage.org_id == org_id))


def usage_data(row: Any, actions: Iterable[str]) -> dict:
    usage, design, artifact, req, label, assignee_label = row[:6]
    document = req.document
    return {
        "id": usage.id, "org_id": usage.org_id, "mesh_hash": usage.mesh_hash,
        "design_id": design.id, "design": {
            "source": design.source, "part_number": design.part_number, "revision": design.revision,
            "iteration": design.iteration, "configuration": design.configuration,
            "lifecycle": design.lifecycle, "evidence": design.evidence, "units": artifact.units,
            "representation": artifact.representation, "valid_from": design.valid_from.isoformat(),
            "valid_to": design.valid_to.isoformat() if design.valid_to else None,
        },
        "program": usage.program, "site": usage.site, "duty": usage.duty,
        "variant": usage.variant, "occurrence": usage.occurrence, "version": usage.version,
        "requirements": document, "requirements_hash": req.digest, "author": req.author,
        "source_time": req.created_at.isoformat(), "source": design.source, "active": row.effective,
        "owner": usage.owner, "owner_label": label or f"Member {usage.owner}",
        "assignee": document.get("assignee") or usage.owner, "due_date": document.get("due_date"),
        "assignee_label": (assignee_label or f"Member {document['assignee']}") if document.get("assignee")
                           else label or f"Member {usage.owner}",
        "permissions": sorted(actions),
        "permissions_change_at": getattr(row, "permissions_change_at", None),
    }


async def require_usage(session: AsyncSession, ctx: OrgAuthContext, usage_id: str, action: str = "read",
                        expected_version: int | None = None, lock: bool = False) -> dict:
    query = usage_rows(ctx.org_id).where(PartUsage.id == usage_id)
    if lock:
        # Lock the head first. A concurrent version change may have replaced the joined requirements.
        await session.scalar(select(PartUsage.id).where(PartUsage.org_id == ctx.org_id,
                             PartUsage.id == usage_id).with_for_update())
    grants = (await permitted(session, ctx, usage_id=usage_id, lock=lock)).get(usage_id)
    if not grants:
        raise missing()
    if action not in grants:
        raise HTTPException(403, "No active permission for this action")
    if action in ("write", "release") and ctx.org_id:
        from src.services.usage_policy import require_change_allowed

        await require_change_allowed(session, ctx.org_id)
    row = (await session.execute(query.execution_options(populate_existing=True))).one_or_none()
    if not row:
        raise missing()
    data = usage_data(row, grants)
    data["permissions_change_at"] = min((g.expires_at for g in grants.values() if g.expires_at), default=None)
    if expected_version is not None and data["version"] != expected_version:
        raise HTTPException(409, "Requirements changed. Reload before saving.")
    if not data["active"] and action not in ("read", "admin"):
        raise HTTPException(409, "Usage outside its effective period")
    return data


async def read_usage_artifact(session: AsyncSession, ctx: OrgAuthContext, usage_id: str,
                              expected_version: int) -> tuple[bytes, str]:
    from src.services.source_artifact_service import _read_source_bytes
    from src.storage import ObjectNotFoundError

    usage = await require_usage(session, ctx, usage_id, expected_version=expected_version, lock=True)
    if not usage["active"]:
        raise HTTPException(409, "Usage outside its effective period")
    try:
        data, suffix = await _read_source_bytes(usage["org_id"], usage["mesh_hash"])
    except (ObjectNotFoundError, FileNotFoundError, ValueError):
        raise HTTPException(404, "Kept source is unavailable")
    if hashlib.sha256(data).hexdigest() != usage["mesh_hash"]:
        raise HTTPException(409, "Kept source differs from the approved identity")
    await require_usage(session, ctx, usage_id, expected_version=expected_version)
    from src.services.tenant_controls import authorized_event

    await authorized_event(session, usage["org_id"], ctx.user_id, "usage.source_access", usage_id,
                           revision=expected_version, actor_type="key" if ctx.api_key_id else "user")
    return data, suffix
