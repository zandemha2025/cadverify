"""Replay only restrictive changes into an offline copy. Keep activation separate."""
from __future__ import annotations

import hmac
import os
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.db.supplier_evidence import SupplierInvitation
from src.db.tenant_controls import ControlledObject, DataHold, TenantPolicy
from src.db.usages import DecisionUsage, UsageGrant, UsageReview
from src.services.tenant_controls import control_event
from src.services.usage_service import digest


def _sign(policy: TenantPolicy, records: dict) -> str:
    return hmac.digest(policy.audit_salt, ("recovery:" + digest(records)).encode(), "sha256").hex()


async def checkpoint(session: AsyncSession, org_id: str) -> dict:
    """Take inside a consistent database snapshot and retain separately from the dump."""
    policy = await session.get(TenantPolicy, org_id)
    if not policy:
        raise ValueError("Unconfigured organization")
    holds = await session.scalars(select(DataHold).filter_by(org_id=org_id, released_at=None))
    protected = [{"id": h.id, "resource": h.resource, "owner": h.owner_id,
                  "created_at": h.created_at.isoformat()} for h in holds]
    disposed = await session.scalars(select(ControlledObject).where(
        ControlledObject.org_id == org_id, ControlledObject.disposed_at.is_not(None)))
    removals = [{"id": r.id, "digest": r.digest, "at": r.disposed_at.isoformat()} for r in disposed if r.disposed_at]
    records = {"tenant": org_id, "version": policy.version, "holds": protected, "disposed": removals}
    withdrawals = await session.scalars(select(UsageReview).where(
        UsageReview.org_id == org_id, UsageReview.action.in_(("reject", "withdraw"))))
    records["withdrawals"] = [{"id": w.id, "decision": w.decision_id, "snapshot": w.snapshot_hash,
                               "at": w.created_at.isoformat()} for w in withdrawals]
    for key, model in (("invitations", SupplierInvitation), ("grants", UsageGrant)):
        rows = await session.scalars(select(model).where(model.org_id == org_id, model.revoked_at.is_not(None)))
        records[key] = [{"id": row.id, "at": row.revoked_at.isoformat()} for row in rows if row.revoked_at]
    return {"records": records, "signature": _sign(policy, records)}


async def replay_offline(session: AsyncSession, org_id: str, journal: dict) -> dict:
    """Never clear a hold, reinstate an invitation, or overwrite evidence in an active workspace."""
    if os.getenv("TENANT_RECOVERY_OFFLINE") != "1":
        raise ValueError("Recovery replay requires a disconnected tenant copy")
    policy = await session.get(TenantPolicy, org_id, with_for_update=True)
    data = journal["records"]
    if (not policy or data["tenant"] != org_id or not hmac.compare_digest(_sign(policy, data), journal["signature"])
            or data["version"] < policy.version):
        raise ValueError("Invalid or stale recovery checkpoint")
    changed = {"holds": 0, "disposed": 0, "invitations": 0, "grants": 0, "withdrawn_decisions": 0}
    for entry in data["holds"]:
        row = await session.get(DataHold, (org_id, entry["id"]))
        if not row:
            session.add(DataHold(id=entry["id"], org_id=org_id, owner_id=entry["owner"],
                                 resource=entry["resource"], created_at=datetime.fromisoformat(entry["created_at"]),
                                 reason="Restored hold. Reconcile the original register before release."))
            changed["holds"] += 1
        elif row.released_at or row.resource != entry["resource"]:
            raise ValueError("Conflicting hold history")
    for entry in data["disposed"]:
        obj = await session.get(ControlledObject, (org_id, entry["id"]))
        if obj and not obj.disposed_at:
            if obj.digest != entry["digest"]:
                raise ValueError("Conflicting object digest")
            obj.ciphertext = None
            obj.disposed_at = datetime.fromisoformat(entry["at"])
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
