"""Bounded encrypted object intake, digest readback and disposal with a tenant key ring.

The local adapter exercises region, key and rotation failures. It does not attest
to a provider's storage encryption, location, backup expiry or key custody.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
from datetime import datetime, timedelta

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import HTTPException, Request
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import load_only

from src.auth.dashboard_session import COOKIE_NAME
from src.auth.rbac import OrgAuthContext
from src.db.engine import get_session_factory
from src.db.tenant_controls import ControlledObject, DataHold, TenantPolicy
from src.services.tenant_controls import (
    admin,
    audit_reference,
    blockers,
    confirm_admin_session,
    control_event,
    held,
    policy_for,
)
from src.services.usage_access import lock_key, now

MAX_BYTES = 4 * 1024 * 1024


def _material(org: str, region: str, version: str | None = None) -> tuple[str, bytes]:
    try:
        config = json.loads(os.environ["TENANT_KEYRING_JSON"])[org]
        if config["region"] != region or region != os.getenv("DEPLOYMENT_DATA_REGION"):
            raise ValueError
        selected = config["current"] if version is None else version
        if not isinstance(selected, str) or not selected.strip():
            raise ValueError
        key = base64.b64decode(config["keys"][selected], validate=True)
        if len(key) != 32:
            raise ValueError
        return selected, key
    except (ValueError, TypeError, KeyError):
        raise HTTPException(503, "Tenant encryption key unavailable") from None


def _key(org: str, region: str, version: str | None = None) -> tuple[str, AESGCM]:
    selected, material = _material(org, region, version)
    return selected, AESGCM(material)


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


def _readable(policy: TenantPolicy, obj: ControlledObject) -> None:
    if obj.disposed_at or obj.ciphertext is None:
        raise HTTPException(410, "Controlled object disposed")
    _require_restricted(policy)
    if policy.profile.get("region") != obj.region:
        raise HTTPException(409, "Confirm the approved region and data boundary")
    if _expired(policy, obj, now()):
        raise HTTPException(410, "Controlled object expired")


def _verified_bytes(obj: ControlledObject, key: AESGCM) -> bytes:
    if obj.ciphertext is None:
        raise HTTPException(410, "Controlled object disposed")
    try:
        data = key.decrypt(obj.nonce, obj.ciphertext, _authenticated_fields(obj))
    except InvalidTag:
        raise HTTPException(409, "Object authentication failed") from None
    if hashlib.sha256(data).hexdigest() != obj.digest:
        raise HTTPException(409, "Object verification failed")
    return data


async def download(session: AsyncSession, org: str, actor: int, object_id: str) -> tuple[bytes, str]:
    policy = await _tenant(session, org)
    obj = await _object(session, org, object_id)
    _readable(policy, obj)
    _, key = _key(org, obj.region, obj.key_version)
    data = _verified_bytes(obj, key)
    await control_event(session, policy, actor, "vault.download_authorized", obj.id, revision=obj.policy_version)
    return data, obj.digest


def _target(policy: TenantPolicy, obj: ControlledObject, current: tuple[str, bytes]) -> str:
    """Bind a confirmation to one file and destination, including a replaced key under the same label."""
    label, material = current
    return audit_reference(policy, json.dumps([
        "vault-encryption", policy.version, obj.id, obj.digest, obj.region, label, hashlib.sha256(material).hexdigest(),
    ]))


async def reencrypt(session: AsyncSession, ctx: OrgAuthContext, cookie: str, object_id: str,
                    version: int, target: str) -> dict:
    org = await admin(session, ctx)
    policy = await _tenant(session, org, version=version)
    await confirm_admin_session(session, ctx, cookie)
    if ctx.user_id != policy.profile["legal_owner_id"]:
        raise HTTPException(403, "Named legal owner required")
    obj = await _object(session, org, object_id)
    _readable(policy, obj)
    if await held(session, org, [obj.digest]):
        raise HTTPException(409, "A legal hold prevents changing this file's encryption.")
    current = _material(org, obj.region)
    if not hmac.compare_digest(_target(policy, obj, current), target):
        raise HTTPException(409, "The file or key changed. Reload the storage receipt.")
    _, previous = _key(org, obj.region, obj.key_version)
    data = _verified_bytes(obj, previous)
    if obj.key_version != current[0]:
        key = AESGCM(current[1])
        obj.key_version = current[0]
        obj.nonce = os.urandom(12)
        obj.ciphertext = key.encrypt(obj.nonce, data, _authenticated_fields(obj))
        if _verified_bytes(obj, key) != data:
            raise HTTPException(409, "Object verification failed")
        await control_event(session, policy, ctx.user_id, "vault.reencrypted", obj.id, revision=obj.policy_version)
    return receipt(obj)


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


async def receipts(session: AsyncSession, org: str, offset: int, actor: int) -> dict:
    """List key dependencies across all retained files without loading ciphertext."""
    policy = await policy_for(session, org)
    region = policy.profile.get("region") if policy else None
    try:
        current = _material(org, region) if region else None
    except HTTPException:
        current = None

    def status(location: str, label: str) -> str:
        if location != region or location != os.getenv("DEPLOYMENT_DATA_REGION"):
            return "other_region"
        if current and label == current[0]:
            return "current"
        try:
            _material(org, location, label)
        except HTTPException:
            return "unavailable"
        return "previous"

    counts = {"current": 0, "previous": 0, "unavailable": 0, "other_region": 0}
    obj = ControlledObject
    groups = await session.execute(select(obj.region, obj.key_version, func.count()).where(
        obj.org_id == org, obj.disposed_at.is_(None)).group_by(obj.region, obj.key_version))
    for location, label, total in groups:
        counts[status(location, label)] += total

    protected = select(DataHold.id).where(
        DataHold.org_id == org, DataHold.released_at.is_(None),
        or_(DataHold.resource.is_(None), DataHold.resource == obj.digest),
    ).exists()
    rows = list(await session.execute(select(obj, protected).where(obj.org_id == org).options(
        load_only(obj.id, obj.digest, obj.data_class, obj.created_at, obj.policy_version,
                  obj.region, obj.key_version, obj.disposed_at)
    ).order_by(obj.created_at.desc(), obj.id.desc()).offset(offset).limit(26)))
    items = []
    ready = (policy and policy.profile["mode"] == "restricted" and actor == policy.profile["legal_owner_id"]
             and not blockers(policy.profile, policy.retention))
    at = now()
    for row, on_hold in rows[:25]:
        state = "disposed" if row.disposed_at else status(row.region, row.key_version)
        expired = bool(policy and _expired(policy, row, at))
        target = None
        if policy and ready and current and state == "previous" and not on_hold and not expired:
            target = _target(policy, row, current)
        items.append({**receipt(row), "key_status": state, "held": on_hold, "expired": expired,
                      "rotation_target": target})
    return {"items": items, "has_more": len(rows) > 25, "key_counts": counts}
