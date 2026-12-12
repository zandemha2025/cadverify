"""Tenant control decisions read only the current authenticated organization's policy."""
from __future__ import annotations

import hmac
import os
from datetime import date, datetime, timedelta
from typing import Any

from fastapi import HTTPException
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from ulid import ULID

from src.auth.rbac import OrgAuthContext
from src.db.tenant_controls import (
    ControlEvent,
    ControlledObject,
    DataHold,
    PolicyChange,
    TenantPolicy,
)
from src.services.usage_access import lock_key, now, principal
from src.services.usage_service import digest

# Unknown defaults are deliberate. An operator fills in the evidence for the
# specific deployment. Public deployment facts expose none of these identifiers.
COPY_PURPOSES = {
    "upload": "Accept files from a signed-in user",
    "url_import": "Fetch a requested source",
    "fusion_addin": "Submit an add-in export",
    "temporary_chunks": "Assemble a multipart upload",
    "queue": "Dispatch work and retain retries",
    "parser_scratch": "Parse geometry",
    "originals": "Retain exact CAD bytes",
    "meshes": "Reuse converted geometry",
    "previews": "Display a rendering",
    "fingerprints": "Identify matching files",
    "decisions": "Reproduce calculations and approvals",
    "archives": "Deliver scoped packages",
    "pdfs": "Present cost reports",
    "quotes": "Compare supplier replies",
    "webhooks": "Deliver integration events",
    "support": "Resolve authorized incidents",
    "analytics": "Measure product use",
    "logs": "Investigate operations",
    "exports": "Supply approved reports",
    "replicas": "Maintain database availability",
    "backups": "Recover stored records",
    "workers": "Execute queued analysis",
    "cache": "Reuse derived values",
    "database": "Store tenant records",
}
DATA_CLASSES = ("originals", "meshes", "previews", "temporary_chunks", "decisions", "archives", "logs",
                "exports", "backups", "quotes", "support", "audit", "replicas", "webhooks")
DEFAULT_REVIEW = {"admin_seats": [], "max_delegation_days": 365, "max_approval_days": None,
                  "separate_grantor": False, "separate_releaser": False}


async def admin(session: AsyncSession, ctx: OrgAuthContext, *, lock: bool = False) -> str:
    if not ctx.org_id or ctx.api_key_id or ctx.is_superadmin:
        raise HTTPException(403, "Identity settings require a customer administrator session")
    member, role, writable = await principal(session, ctx.org_id, ctx.user_id, lock=lock)
    if member.org_role != "admin" or role == "superadmin" or not writable:
        raise HTTPException(403, "Customer administrator required")
    return ctx.org_id


async def confirm_admin_session(session: AsyncSession, ctx: OrgAuthContext, cookie: str) -> None:
    """Hold the current account and membership through the short write transaction."""
    from src.auth.dashboard_session import unsign_payload
    from src.db.models import User

    await admin(session, ctx, lock=True)
    login = unsign_payload(cookie)
    version = await session.scalar(select(User.session_version).where(User.id == ctx.user_id))
    if not login or login.user_id != ctx.user_id or login.session_version != version:
        raise HTTPException(401, "Sign in again to confirm this action")


async def policy_for(session: AsyncSession, org_id: str, *, lock: bool = False) -> TenantPolicy | None:
    query = select(TenantPolicy).where(TenantPolicy.org_id == org_id).execution_options(populate_existing=True)
    return await session.scalar(query.with_for_update(read=True) if lock else query)


async def external_blocked(session: AsyncSession, org_id: str, *, lock: bool = True) -> bool:
    """Check the issuer even when the requester has no session or belongs to a different tenant."""
    from src.services.tenant_processors import restricted

    if restricted():
        return True
    policy = await policy_for(session, org_id, lock=lock)
    return bool(policy and (policy.profile["mode"] == "restricted" or policy.profile["incident_hold"]))


async def governance(session: AsyncSession, org_id: str) -> dict:
    policy = await policy_for(session, org_id, lock=True)
    return {**DEFAULT_REVIEW, **(policy.profile.get("review", {}) if policy else {}),
            "incident_hold": bool(policy and policy.profile.get("incident_hold"))}


def inventory(profile: dict, retention: dict) -> list[dict]:
    supplied = {item["kind"]: item for item in profile.get("inventory", [])}
    return [{"kind": kind, "purpose": purpose, "decision": "unknown", "evidence_date": None, "valid_until": None,
             "processor": None, "classification": None, "region": None, "key_owner": None, "access": None,
             "contract_ref": None, "disposal": None, "retention": retention.get(kind),
             **supplied.get(kind, {})} for kind, purpose in COPY_PURPOSES.items()]


def blockers(profile: dict, retention: dict) -> list[str]:
    problems = []
    if not profile.get("versions"):
        problems.append("release_versions")
    if profile.get("incident_hold"):
        problems.append("incident_hold")
    region = profile.get("region")
    if not region or region != os.getenv("DEPLOYMENT_DATA_REGION"):
        problems.append("deployment_region")
    today = now().date()
    for entry in inventory(profile, retention):
        kind = entry["kind"]
        if entry["decision"] == "unknown":
            problems.append(f"unresolved:{kind}")
        elif not entry.get("valid_until") or date.fromisoformat(entry["valid_until"]) < today:
            problems.append(f"expiry:{kind}")
        elif entry["decision"] == "allowed" and entry["region"] != region:
            problems.append(f"region:{kind}")
        elif entry["decision"] == "forbidden" and kind in ("upload", "originals", "database", "backups", "logs"):
            problems.append(f"forbidden:{kind}")
    for key in ("originals", "backups"):
        if key not in retention:
            problems.append(f"retention:{key}")
    return problems


def _hold(row: DataHold) -> dict:
    return {k: getattr(row, k) for k in ("id", "owner_id", "resource", "reason", "created_at",
                                         "released_at", "released_by", "release_reason")}


async def describe(session: AsyncSession, org: str) -> dict:
    policy = await policy_for(session, org)
    profile = policy.profile if policy else {}
    retention = policy.retention if policy else {}
    holds = await session.scalars(select(DataHold).where(DataHold.org_id == org).order_by(DataHold.created_at.desc()))
    count = await session.scalar(select(func.count()).select_from(ControlEvent).filter_by(org_id=org))
    return {"version": policy.version if policy else 0,
            "profile": {**profile, "review": {**DEFAULT_REVIEW, **profile.get("review", {})}},
            "inventory": inventory(profile, retention), "retention": retention, "holds": [_hold(r) for r in holds],
            "events_count": count, "blockers": blockers(profile, retention), "classes": DATA_CLASSES}


def audit_reference(policy: TenantPolicy, value: str) -> str:
    return hmac.digest(policy.audit_salt, value.encode(), "sha256").hex()


async def control_event(session: AsyncSession, policy: TenantPolicy, actor: int | None, action: str,
                        resource: str, *, outcome: str = "allowed", reason: str = "policy",
                        revision: int | None = None, actor_type: str = "user", correlation: str | None = None) -> None:
    """Use a fixed vocabulary and pseudonyms. Never copy the request, CAD, link or free-text note."""
    uid = str(ULID())
    payload = {"id": uid, "actor_type": actor_type, "principal": audit_reference(policy, f"user:{actor}"),
               "tenant": audit_reference(policy, "organization:" + policy.org_id), "scope": action.partition(".")[0],
               "resource": audit_reference(policy, "resource:" + resource), "revision": revision, "action": action,
               "result": outcome, "reason": reason, "policy_version": policy.version, "utc": now().isoformat(),
               "correlation": audit_reference(policy, correlation) if correlation else uid}
    session.add(ControlEvent(org_id=policy.org_id, id=uid, payload=payload, digest=digest(payload)))
    await session.flush()


async def authorized_event(session: AsyncSession, org: str, actor: int | None, action: str, resource: str,
                           **details: Any) -> None:
    policy = await policy_for(session, org)
    if policy:
        await control_event(session, policy, actor, action, resource, **details)


async def held(session: AsyncSession, org: str, resources: list[str] | None = None) -> bool:
    query = select(DataHold.id).where(DataHold.org_id == org, DataHold.released_at.is_(None))
    if resources is not None:
        query = query.where(or_(DataHold.resource.is_(None), DataHold.resource.in_(resources)))
    return await session.scalar(query.limit(1)) is not None


async def check_departure(session: AsyncSession, org: str, user_id: int, *, lock: bool = True) -> None:
    """Voluntary changes need a successor. Forced identity suspension must still take effect."""
    policy = await policy_for(session, org, lock=lock)
    if not policy:
        return
    if policy.profile.get("legal_owner_id") == user_id:
        raise HTTPException(409, "Transfer legal ownership before changing this administrator's access")
    if policy.profile.get("identity") == "oidc_mfa" and policy.profile.get("recovery_admin_id") == user_id:
        raise HTTPException(409, "Assign a different recovery administrator before removing this account")


async def ensure_disposal_allowed(
    session: AsyncSession, org: str, resources: list[str] | None = None, *, lock: bool = True,
) -> None:
    """Only previews and preflight before billing may opt out of the hold issuance lock."""
    if lock:
        await lock_key(session, "controls", org)
    if await external_blocked(session, org, lock=lock):
        raise HTTPException(409, "Legacy disposal is paused by the current tenant policy")
    if await held(session, org, resources):
        raise HTTPException(409, "Disposal is paused by an active hold")
    if resources is None and await session.scalar(select(ControlledObject.id).where(
            ControlledObject.org_id == org, ControlledObject.disposed_at.is_(None)).limit(1)):
        raise HTTPException(409, "Dispose of the controlled records under their retention policy first")


async def _profile(session: AsyncSession, org: str, incoming: dict, current: dict) -> dict:
    owner, role, writable = await principal(session, org, incoming["legal_owner_id"], lock=True)
    if owner.org_role != "admin" or role == "superadmin" or not writable:
        raise HTTPException(422, "Legal owner must be an active customer administrator")
    if incoming["legal_owner_id"] != current.get("legal_owner_id") and await held(session, org):
        raise HTTPException(409, "Resolve holds before changing the legal owner")
    versions = incoming.get("versions")
    if versions and len(set(versions.values())) != 1:
        raise HTTPException(409, "Release differs across web, API, worker and schema")
    keys = [row["kind"] for row in incoming["inventory"]]
    if len(keys) != len(set(keys)) or set(keys) - COPY_PURPOSES.keys():
        raise HTTPException(422, "Duplicate or unsupported inventory item")
    for row in incoming["inventory"]:
        issued = date.fromisoformat(row["evidence_date"])
        if issued > now().date():
            raise HTTPException(422, "Evidence date is in the future")
        if row.get("valid_until") and date.fromisoformat(row["valid_until"]) < issued:
            raise HTTPException(422, "The evidence end date precedes the issue date")
    return incoming


async def change(session: AsyncSession, ctx: OrgAuthContext, operation: str, body: dict,
                 *, hold_id: str | None = None, mfa_session: bool = False) -> dict:
    org = await admin(session, ctx)
    await lock_key(session, "controls", org)
    previous = await session.get(PolicyChange, (org, body["command_id"]))
    if operation == "profile" and body["profile"].get("named_only_programs") is None:
        body = {**body, "profile": {k: v for k, v in body["profile"].items() if k != "named_only_programs"}}
    fingerprint = digest({"operation": operation, "body": body, "hold_id": hold_id})
    if previous:
        if previous.actor != ctx.user_id or previous.request_digest != fingerprint:
            raise HTTPException(409, "Command already used")
        return await describe(session, org)
    policy = await session.get(TenantPolicy, org, with_for_update=True, populate_existing=True)
    if body["expected_version"] != (policy.version if policy else 0):
        raise HTTPException(409, "The tenant policy changed. Reload before saving.")
    if not policy:
        if operation != "profile":
            raise HTTPException(409, "Set a legal owner and profile first")
        policy = TenantPolicy(org_id=org, version=0, audit_salt=os.urandom(32), profile={}, retention={})
    retired = None
    if operation == "profile" and "named_only_programs" in policy.profile:
        body["profile"].setdefault("named_only_programs", policy.profile["named_only_programs"])
    if not policy.version and operation == "profile" and body["profile"]["legal_owner_id"] != ctx.user_id:
        raise HTTPException(403, "The initial legal owner must configure the policy")
    if operation == "recover_identity":
        # A designated operator may restore sign-in after the owner leaves.
        # Copy every other field directly from the locked policy, including holds and custody.
        if (not mfa_session or policy.profile.get("identity") != "oidc_mfa"
                or policy.profile.get("recovery_admin_id") != ctx.user_id):
            raise HTTPException(403, "Designated recovery administrator required")
        policy.profile = {**policy.profile, "identity": "local"}
    elif operation == "profile":
        if policy.version and policy.profile.get("legal_owner_id") != ctx.user_id:
            raise HTTPException(403, "Policy change requires the legal owner")
        if body["profile"]["identity"] == "oidc_mfa":
            from src.auth import two_step
            from src.auth.sso_org import sso_org_id

            recovery = body["profile"].get("recovery_admin_id")
            if sso_org_id() != org:
                raise HTTPException(409, "The identity provider does not serve this organization")
            if body["profile"]["legal_owner_id"] != ctx.user_id:
                raise HTTPException(409, "Restore standard sign-in before transferring ownership")
            if not mfa_session or not recovery or recovery == ctx.user_id:
                raise HTTPException(409, "Use OIDC MFA, then choose a separate local MFA recovery administrator")
            member, role, writable = await principal(session, org, recovery, lock=True)
            challenge = await two_step.load(session, recovery, for_update=True)
            if (not writable or member.org_role != "admin" or role == "superadmin" or not challenge
                    or not challenge.enabled or await two_step.signs_in_with_single_sign_on(session, recovery)):
                raise HTTPException(409, "Recovery administrator must have local MFA enabled")
        from src.services.release_programs import programs, retire_links

        profile = await _profile(session, org, body["profile"], policy.profile)
        labels = programs(profile.get("named_only_programs", []))
        if labels and labels != programs(policy.profile.get("named_only_programs", [])):
            retired = await retire_links(session, org, labels)
        policy.profile = profile
    else:
        if policy.profile.get("legal_owner_id") != ctx.user_id:
            raise HTTPException(403, "Only the named legal owner can change retention and holds")
        if operation == "retention":
            rules = {row["data_class"]: row for row in body["rules"]}
            if set(rules) - set(DATA_CLASSES) or len(rules) != len(body["rules"]):
                raise HTTPException(422, "Duplicate or unknown data class")
            policy.retention = {**policy.retention, **rules}
        elif operation == "hold":
            hold_id = str(ULID())
            session.add(DataHold(org_id=org, id=hold_id, owner_id=ctx.user_id,
                                 resource=body["resource"], reason=body["reason"]))
        elif operation == "release_hold":
            hold = await session.get(DataHold, (org, hold_id))
            if not hold or hold.owner_id != ctx.user_id:
                raise HTTPException(404, "Hold not found")
            if hold.released_at:
                raise HTTPException(409, "Hold already released")
            hold.released_at, hold.released_by, hold.release_reason = now(), ctx.user_id, body["reason"]
        else:
            raise ValueError("Unknown policy operation")
    policy.version += 1
    session.add(policy)
    session.add(PolicyChange(org_id=org, id=body["command_id"], version=policy.version, actor=ctx.user_id,
                             action=operation, request_digest=fingerprint,
                             state={"profile": policy.profile, "retention": policy.retention, "hold_id": hold_id,
                                    "retired_links": retired}))
    await control_event(session, policy, ctx.user_id, "controls." + operation, hold_id or org,
                        correlation=body["command_id"])
    return await describe(session, org)


async def check_key_lifetime(session: AsyncSession, org: str, expires_at: datetime | None) -> None:
    policy = await policy_for(session, org)
    maximum = policy.profile.get("max_key_days") if policy else None
    if maximum and (not expires_at or expires_at > now() + timedelta(days=maximum)):
        raise HTTPException(403, "Choose a key lifetime within the tenant limit")


async def administration(session: AsyncSession, ctx: OrgAuthContext, mfa_session: bool) -> dict:
    """Recovery information for the active workspace, without keys or delivery bodies."""
    from src.db.models import Membership, User
    from src.db.tenant_controls import AuditDelivery
    from src.services import tenant_processors, tenant_vault, tenant_workload

    org = await admin(session, ctx)
    members = (await session.execute(select(User.id, User.full_name).join(
        Membership, Membership.user_id == User.id).where(
        Membership.org_id == org, Membership.org_role == "admin",
        User.is_active.is_(True), User.role.in_(("admin", "analyst"))).order_by(User.id).limit(501))).all()
    pending = await session.scalar(select(AuditDelivery).filter_by(org_id=org, acknowledged_at=None))
    policy = await policy_for(session, org)
    return {
        "key_available": tenant_vault.configured(org, policy.profile.get("region") if policy else None),
        "capacity": tenant_workload.capacity_status(),
        "organization": org, "actor": ctx.user_id, "oidc_mfa": mfa_session,
        "administrators": [{"id": uid, "label": label} for uid, label in members[:500]],
        "truncated": len(members) > 500,
        "region": os.getenv("DEPLOYMENT_DATA_REGION") or None,
        "dedicated_restrictions": tenant_processors.restricted(),
        "processors_enabled": [k for k in ("analytics", "sms", "crm", "crash", "tracing")
                               if tenant_processors.destination_allowed(k)],
        "pending": {"id": pending.id, "digest": pending.digest, "count": len(pending.event_ids),
                    "created_at": pending.created_at} if pending else None,
    }


async def staff_grants(session: AsyncSession, ctx: OrgAuthContext, offset: int) -> dict:
    from sqlalchemy import and_

    from src.db.models import Membership, User
    from src.db.usages import PartUsage, UsageGrant
    from src.services.usage_access import POLICY_VERSION, permitted

    org = await admin(session, ctx)
    grants = await permitted(session, ctx)
    authorized = [uid for uid, actions in grants.items() if "admin" in actions]
    rows = (await session.execute(select(UsageGrant, PartUsage, User.full_name, User.is_active, Membership.id)
             .join(PartUsage, and_(UsageGrant.usage_id == PartUsage.id, UsageGrant.org_id == PartUsage.org_id))
             .join(User, User.id == UsageGrant.user_id)
             .outerjoin(Membership, and_(Membership.org_id == org, Membership.user_id == User.id,
                                         Membership.id == UsageGrant.membership_id))
             .where(UsageGrant.org_id == org, UsageGrant.usage_id.in_(authorized),
                    UsageGrant.action == "read", User.role == "superadmin")
             .order_by(UsageGrant.created_at.desc(), UsageGrant.id.desc()).offset(offset).limit(26))).all()
    current = now()
    items = []
    for grant, usage, label, active, membership in rows[:25]:
        state = ("revoked" if grant.revoked_at else "expired" if not grant.expires_at or grant.expires_at <= current
                 else "inactive" if not active or not membership or grant.policy_version != POLICY_VERSION
                 else "scheduled" if grant.valid_from > current else "active")
        items.append({
            "id": grant.id, "usage_id": usage.id, "version": usage.version, "program": usage.program,
            "site": usage.site, "occurrence": usage.occurrence, "user_id": grant.user_id, "label": label,
            "grantor": grant.grantor, "reason": grant.reason, "from": grant.valid_from, "until": grant.expires_at,
            "state": state, "revoked_at": grant.revoked_at,
        })
    return {"items": items, "has_more": len(rows) > 25}
