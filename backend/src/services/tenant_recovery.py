"""Replay only restrictive changes into an offline copy. Keep activation separate."""
from __future__ import annotations

import hashlib
import hmac
import os
from datetime import UTC, datetime

from sqlalchemy import LargeBinary, delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.db.models import (
    Analysis,
    ApiKey,
    AuditLog,
    CostDecision,
    Membership,
    RfqPackage,
    User,
)
from src.db.supplier_evidence import SupplierInvitation
from src.db.tenant_controls import (
    AuditDelivery,
    ControlEvent,
    ControlledObject,
    DataHold,
    PolicyChange,
    TenantPolicy,
)
from src.db.usages import DecisionUsage, UsageGrant, UsageReview
from src.services.tenant_controls import control_event
from src.services.usage_service import digest


def _sign(policy: TenantPolicy, records: dict) -> str:
    return hmac.digest(policy.audit_salt, ("recovery:" + digest(records)).encode(), "sha256").hex()


_PUBLIC = (Analysis, CostDecision, RfqPackage)


async def _authority(session: AsyncSession, org: str) -> dict[str, dict]:
    """Retain fingerprints of valid identities, never secrets, public URLs or user names."""
    members = await session.execute(select(
        Membership.id, Membership.user_id, Membership.org_role, User.role, User.session_version, User.is_active
    ).join(User, User.id == Membership.user_id).where(Membership.org_id == org))
    keys = await session.execute(select(
        ApiKey.id, ApiKey.user_id, ApiKey.hmac_index, ApiKey.scope, ApiKey.expires_at
    ).where(ApiKey.org_id == org, ApiKey.revoked_at.is_(None)))
    result = {
        "memberships": {digest({"member": list(r)}): (r.id, r.user_id) for r in members},
        "keys": {digest({"credential": [*r[:4], str(r.expires_at)]}): r.id for r in keys},
        "public_links": {},
    }
    for model in _PUBLIC:
        # Include even links suppressed by current usage grants. A restored
        # database may predate the grant that hides a shared part.
        table = model.__table__
        rows = await session.execute(select(table.c.id, table.c.share_short_id).where(
            table.c.org_id == org, table.c.share_short_id.is_not(None),
            table.c.share_revoked_at.is_(None), table.c.is_public.is_(True)))
        for row in rows:
            result["public_links"][digest({"record": [table.name, row.id, row.share_short_id]})] = (table, row.id)
    return result


async def _remove_stale_authority(session: AsyncSession, org: str, allowed: dict) -> dict:
    stale = await _authority(session, org)
    for kind, rows in stale.items():
        for fingerprint in allowed[kind]:
            rows.pop(fingerprint, None)
    for member, user in stale["memberships"].values():
        await session.execute(delete(Membership).where(Membership.id == member, Membership.org_id == org))
        await session.execute(update(User).where(User.id == user, User.current_org_id == org).values(current_org_id=None))
    instant = datetime.now(UTC)
    if stale["keys"]:
        await session.execute(update(ApiKey).where(
            ApiKey.org_id == org, ApiKey.id.in_(list(stale["keys"].values()))).values(revoked_at=instant))
    for table, uid in stale["public_links"].values():
        await session.execute(table.update().where(table.c.org_id == org, table.c.id == uid).values(
            is_public=False, share_revoked_at=instant))
    return {kind: len(rows) for kind, rows in stale.items()}


def _canonical(value):
    if isinstance(value, datetime):
        return value.astimezone(UTC).isoformat()
    return value


async def _evidence(session: AsyncSession, policy: TenantPolicy) -> dict:
    """Fingerprint the offline controls without copying file bodies, audit details or hold reasons."""
    records: dict[str, object] = {"policy": digest({"profile": policy.profile, "retention": policy.retention})}
    for model in (PolicyChange, DataHold, ControlledObject, ControlEvent, AuditDelivery, AuditLog):
        # Hash binary columns in Postgres so a page never fetches a batch of full encrypted files.
        fields = [
            func.encode(func.sha256(col), "hex").label(col.name) if isinstance(col.type, LargeBinary) else col
            for col in model.__table__.columns
        ]
        query = select(*fields).where(model.org_id == policy.org_id).order_by(model.id)
        if model is AuditLog:
            query = query.where(model.resource_type == "audit_delivery")
        entries = await session.stream(query.execution_options(yield_per=32))
        checksum = hashlib.sha256()
        count = 0
        async for row in entries.mappings():
            checksum.update(bytes.fromhex(digest({k: _canonical(v) for k, v in row.items()})))
            count += 1
        records[model.__tablename__] = {"count": count, "sha256": checksum.hexdigest()}
    return records


async def checkpoint(session: AsyncSession, org_id: str) -> dict:
    """Take inside a consistent database snapshot and retain separately from the dump."""
    policy = await session.get(TenantPolicy, org_id)
    if not policy:
        raise ValueError("Unconfigured organization")
    holds = await session.scalars(select(DataHold).filter_by(org_id=org_id, released_at=None).order_by(DataHold.id))
    protected = [{"id": h.id, "resource": h.resource, "owner": h.owner_id,
                  "created_at": h.created_at.isoformat()} for h in holds]
    disposed = await session.scalars(select(ControlledObject).where(
        ControlledObject.org_id == org_id, ControlledObject.disposed_at.is_not(None)).order_by(ControlledObject.id))
    removals = [{"id": r.id, "digest": r.digest, "at": r.disposed_at.isoformat()} for r in disposed if r.disposed_at]
    records = {"tenant": org_id, "version": policy.version, "holds": protected, "disposed": removals}
    withdrawals = await session.scalars(select(UsageReview).where(
        UsageReview.org_id == org_id, UsageReview.action.in_(("reject", "withdraw"))).order_by(UsageReview.id))
    records["withdrawals"] = [{"id": w.id, "decision": w.decision_id, "snapshot": w.snapshot_hash,
                               "at": w.created_at.isoformat()} for w in withdrawals]
    for key, model in (("invitations", SupplierInvitation), ("grants", UsageGrant)):
        rows = await session.scalars(select(model).where(
            model.org_id == org_id, model.revoked_at.is_not(None)).order_by(model.id))
        records[key] = [{"id": row.id, "at": row.revoked_at.isoformat()} for row in rows if row.revoked_at]
    records["authority"] = {k: sorted(v) for k, v in (await _authority(session, org_id)).items()}
    records["evidence"] = await _evidence(session, policy)
    return {"records": records, "signature": _sign(policy, records)}


def _validate(policy: TenantPolicy | None, org_id: str, journal: dict) -> tuple[TenantPolicy, dict]:
    data = journal.get("records")
    signature = journal.get("signature")
    if (not policy or not isinstance(data, dict) or data.get("tenant") != org_id
            or not isinstance(signature, str) or not signature.isascii()
            or not hmac.compare_digest(_sign(policy, data), signature)
            or data["version"] < policy.version):
        raise ValueError("Invalid or stale recovery checkpoint")
    return policy, data


def _require_offline(session: AsyncSession) -> None:
    if os.getenv("TENANT_RECOVERY_OFFLINE") != "1":
        raise ValueError("Recovery requires a disconnected tenant copy")
    if session.new or session.dirty or session.deleted:
        raise ValueError("Use a clean recovery session")


async def verify_offline(session: AsyncSession, org_id: str, journal: dict) -> None:
    """Compare an exact restore in a read-only, repeatable snapshot before exercising the copy."""
    _require_offline(session)
    _validate(await session.get(TenantPolicy, org_id), org_id, journal)
    restored = await checkpoint(session, org_id)
    if not hmac.compare_digest(restored["signature"], journal["signature"]):
        raise ValueError("Restored controls differ from the signed checkpoint")


async def replay_offline(session: AsyncSession, org_id: str, journal: dict) -> dict:
    """Reject a conflict without leaving partial restrictions in the caller's transaction."""
    _require_offline(session)
    async with session.begin_nested():
        policy, data = _validate(await session.get(TenantPolicy, org_id, with_for_update=True), org_id, journal)
        return await _restrict(session, org_id, policy, data)


async def _restrict(session: AsyncSession, org_id: str, policy: TenantPolicy, data: dict) -> dict:
    changed = {"holds": 0, "disposed": 0, "invitations": 0, "grants": 0, "withdrawn_decisions": 0}
    changed.update(await _remove_stale_authority(session, org_id, data["authority"]))
    for entry in data["holds"]:
        row = await session.get(DataHold, (org_id, entry["id"]))
        if not row:
            session.add(DataHold(id=entry["id"], org_id=org_id, owner_id=entry["owner"],
                                 resource=entry["resource"], created_at=datetime.fromisoformat(entry["created_at"]),
                                 reason="Restored hold. Reconcile the original register before release."))
            changed["holds"] += 1
        elif (row.released_at or row.resource != entry["resource"] or row.owner_id != entry["owner"]
              or row.created_at != datetime.fromisoformat(entry["created_at"])):
            raise ValueError("Conflicting hold history")
    for entry in data["disposed"]:
        obj = await session.get(ControlledObject, (org_id, entry["id"]))
        if not obj:
            continue
        at = datetime.fromisoformat(entry["at"])
        if obj.digest != entry["digest"] or (obj.disposed_at and (
                obj.disposed_at != at or obj.ciphertext is not None)):
            raise ValueError("Conflicting object history")
        if not obj.disposed_at:
            obj.ciphertext = None
            obj.disposed_at = at
            changed["disposed"] += 1
    for key, model in (("invitations", SupplierInvitation), ("grants", UsageGrant)):
        for record in data[key]:
            revoked = await session.scalar(select(model).filter_by(org_id=org_id, id=record["id"]))
            if revoked and not revoked.revoked_at:
                revoked.revoked_at = datetime.fromisoformat(record["at"])
                changed[key] += 1
    # An earlier backup cannot establish a later reviewer's authority. Retire
    # the old decision rather than issuing a new review on that person's behalf.
    for event in data["withdrawals"]:
        if await session.get(UsageReview, (org_id, event["id"])):
            continue
        decision = await session.get(DecisionUsage, (org_id, event["decision"]))
        if decision and not decision.superseded_at:
            if decision.snapshot_hash != event["snapshot"]:
                raise ValueError("Conflicting decision snapshot")
            decision.superseded_at = datetime.fromisoformat(event["at"])
            changed["withdrawn_decisions"] += 1
    if any(changed.values()) or not policy.profile.get("incident_hold"):
        policy.profile = {**policy.profile, "incident_hold": True}
        await control_event(session, policy, None, "recovery.quarantined", org_id, actor_type="system")
    return changed
