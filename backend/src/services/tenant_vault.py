"""Bounded encrypted object intake, digest readback and disposal with a tenant key ring.

The local adapter exercises region, key and rotation failures. It does not attest
to a provider's storage encryption, location, backup expiry or key custody.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
from datetime import datetime, timedelta

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.dashboard_session import COOKIE_NAME
from src.auth.rbac import OrgAuthContext
from src.db.engine import get_session_factory
from src.db.tenant_controls import ControlledObject, TenantPolicy
from src.services.tenant_controls import (
    admin,
    blockers,
    confirm_admin_session,
    control_event,
    held,
    policy_for,
)
from src.services.usage_access import lock_key, now

MAX_BYTES = 4 * 1024 * 1024


def _key(org: str, region: str, version: str | None = None) -> tuple[str, AESGCM]:
    try:
        config = json.loads(os.environ["TENANT_KEYRING_JSON"])[org]
        if config["region"] != region or region != os.getenv("DEPLOYMENT_DATA_REGION"):
            raise ValueError
        selected = version or config["current"]
        key = base64.b64decode(config["keys"][selected], validate=True)
        if len(key) != 32:
            raise ValueError
        return selected, AESGCM(key)
    except (ValueError, TypeError, KeyError):
        raise HTTPException(503, "Tenant encryption key unavailable") from None


def configured(org: str, region: str | None) -> bool:
    if not region:
        return False
    try:
        _key(org, region)
    except HTTPException:
        return False
    return True


def _authenticated_fields(row: ControlledObject) -> bytes:
    return json.dumps([row.org_id, row.id, row.data_class, row.region, row.policy_version,
                       row.key_version, row.digest], separators=(",", ":")).encode()


async def _tenant(session: AsyncSession, org: str, *, version: int | None = None) -> TenantPolicy:
    await lock_key(session, "controls", org)
    policy = await policy_for(session, org, lock=True)
    if not policy and version is None:
        raise HTTPException(404, "Object not found")
    if not policy or (version is not None and policy.version != version):
        raise HTTPException(409, "Confirm the current tenant policy")
    return policy


async def _object(session: AsyncSession, org: str, object_id: str) -> ControlledObject:
    row = await session.get(ControlledObject, (org, object_id))
    if not row:
        raise HTTPException(404, "Object not found")
    return row


def receipt(obj: ControlledObject) -> dict:
    return {"id": obj.id, "sha256": obj.digest, "data_class": obj.data_class, "created_at": obj.created_at,
            "policy_version": obj.policy_version, "region": obj.region, "disposed_at": obj.disposed_at}


def _require_restricted(policy: TenantPolicy) -> None:
    if policy.profile["mode"] != "restricted" or blockers(policy.profile, policy.retention):
        raise HTTPException(409, "Unresolved deployment or retention evidence")


async def upload(session: AsyncSession, ctx: OrgAuthContext, command_id: str, version: int, request: Request) -> dict:
    # Reject unapproved transfers before accepting any bytes. Release the connection
    # so a slow sender cannot hold up an incident order, offboarding or key rotation.
    async with get_session_factory()() as admission:
        org = await admin(admission, ctx)
        initial = await policy_for(admission, org)
        if not initial or initial.version != version:
            raise HTTPException(409, "Confirm the current tenant policy")
        _require_restricted(initial)
        _key(org, initial.profile["region"])

    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_BYTES:
            raise HTTPException(413, "Controlled upload exceeds four MiB")
        data.extend(chunk)
    if not data:
        raise HTTPException(422, "Empty upload")
    digest = hashlib.sha256(data).hexdigest()
    policy = await _tenant(session, org, version=version)
    await confirm_admin_session(session, ctx, request.cookies.get(COOKIE_NAME, ""))
    _require_restricted(policy)
    actor, region = ctx.user_id, policy.profile["region"]
    key_version, key = _key(org, region)
    prior = await session.get(ControlledObject, (org, command_id))
    if prior:
        if prior.digest != digest or prior.owner_id != actor or prior.disposed_at:
            raise HTTPException(409, "Object command already used")
        return receipt(prior)
    obj = ControlledObject(id=command_id, org_id=org, owner_id=actor, data_class="originals",
                           policy_version=version, region=region, key_version=key_version,
                           digest=digest, nonce=os.urandom(12))
    obj.ciphertext = key.encrypt(obj.nonce, bytes(data), _authenticated_fields(obj))
    data.clear()
    session.add(obj)
    await control_event(session, policy, actor, "vault.created", obj.id, revision=version)
    return receipt(obj)


async def download(session: AsyncSession, org: str, actor: int, object_id: str) -> tuple[bytes, str]:
    policy = await _tenant(session, org)
    obj = await _object(session, org, object_id)
    if obj.disposed_at or obj.ciphertext is None:
        raise HTTPException(410, "Controlled object disposed")
    _require_restricted(policy)
    if policy.profile.get("region") != obj.region:
        raise HTTPException(409, "Confirm the approved region and data boundary")
    if _expired(policy, obj, now()):
        raise HTTPException(410, "Controlled object expired")
    _, key = _key(org, obj.region, obj.key_version)
    try:
        data = key.decrypt(obj.nonce, obj.ciphertext, _authenticated_fields(obj))
    except InvalidTag:
        raise HTTPException(409, "Object authentication failed") from None
    if hashlib.sha256(data).hexdigest() != obj.digest:
        raise HTTPException(409, "Object verification failed")
    await control_event(session, policy, actor, "vault.download_authorized", obj.id, revision=obj.policy_version)
    return data, obj.digest


def _expired(policy: TenantPolicy, obj: ControlledObject, at: datetime) -> bool:
    rule = policy.retention.get(obj.data_class)
    return bool(rule and obj.created_at + timedelta(days=rule["days"]) <= at)


async def disposal(session: AsyncSession, org: str, actor: int, object_id: str,
                   *, version: int | None = None, at: datetime | None = None) -> dict:
    policy = await _tenant(session, org, version=version)
    obj = await _object(session, org, object_id)
    instant = at or now()
    protected = await held(session, org, [obj.digest])
    expired = _expired(policy, obj, instant)
    allowed = expired and not protected and not obj.disposed_at and not policy.profile["incident_hold"]
    if version is not None and not obj.disposed_at:
        if actor != policy.profile["legal_owner_id"]:
            raise HTTPException(403, "Named legal owner required")
        if not allowed:
            raise HTTPException(409, "Disposal is not authorized")
        obj.ciphertext = None
        obj.disposed_at = instant
        await control_event(session, policy, actor, "vault.disposed", obj.id, revision=version)
    return {**receipt(obj), "held": protected, "expired": expired, "eligible": bool(allowed and not obj.disposed_at),
            "state": "disposed" if obj.disposed_at else "held" if protected else "expired" if expired else "retained",
            "backup_disposal": "unverified"}


async def receipts(session: AsyncSession, org: str, offset: int) -> dict:
    from sqlalchemy import select
    from sqlalchemy.orm import load_only

    obj = ControlledObject
    rows = list(await session.scalars(select(obj).where(obj.org_id == org).options(
        load_only(obj.id, obj.digest, obj.data_class, obj.created_at, obj.policy_version, obj.region, obj.disposed_at)
    ).order_by(obj.created_at.desc(), obj.id.desc()).offset(offset).limit(26)))
    return {"items": [receipt(row) for row in rows[:25]], "has_more": len(rows) > 25}
