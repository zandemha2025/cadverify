"""Replayable, tenant-scoped audit exports with explicit downstream acknowledgement."""

from __future__ import annotations

import csv
import io
import json
from datetime import datetime, timedelta
from hashlib import sha256
from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import Text, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.db.models import AuditLog
from src.db.tenant_controls import AuditDelivery, ControlEvent, TenantPolicy
from src.services.audit_service import append_audit_entry
from src.services.csv_safe import safe_cell
from src.services.tenant_controls import audit_reference, policy_for
from src.services.usage_access import lock_key, now
from src.services.usage_service import digest

_HASH = r"^[a-f0-9]{64}$"
_ID = r"^[0-7][0-9A-HJKMNP-TV-Z]{25}$"
Reference = Annotated[str, Field(pattern=_HASH)]
Positive = Annotated[int, Field(gt=0)]


class _Event(BaseModel):
    """Fail closed if an unexpected field, plaintext identity or incorrect row is stored."""

    model_config = ConfigDict(strict=True, extra="forbid")
    id: str = Field(pattern=_ID)
    utc: str
    tenant: Reference
    actor_type: Literal["user", "key", "system"]
    principal: Reference
    scope: str
    resource: Reference
    revision: Positive | None
    action: str = Field(pattern=r"^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$", max_length=128)
    result: Literal["allowed", "denied"]
    reason: Literal["policy", "incident_hold", "restricted_ingress"]
    policy_version: Positive
    correlation: Reference | Annotated[str, Field(pattern=_ID)]


def _verified(row: ControlEvent, policy: TenantPolicy) -> dict:
    try:
        event = _Event.model_validate(row.payload)
        if (
            row.id != event.id
            or event.tenant != audit_reference(policy, "organization:" + row.org_id)
            or event.scope != event.action.partition(".")[0]
            or event.policy_version > policy.version
            or (len(event.correlation) == 26 and event.correlation != event.id)
            or datetime.fromisoformat(event.utc).utcoffset() != timedelta(0)
            or row.digest != digest(row.payload)
        ):
            raise ValueError
    except (ValidationError, ValueError):
        raise HTTPException(409, "Audit evidence changed. Check the stored event before exporting.") from None
    return {**row.payload, "digest": row.digest}


async def events(
    session: AsyncSession,
    org: str,
    *,
    limit: int = 100,
    ids: list[str] | None = None,
    event_id: str | None = None,
) -> list[dict]:
    query = select(ControlEvent).where(ControlEvent.org_id == org)
    if ids is None:
        if event_id:
            query = query.where(ControlEvent.id == event_id)
        query = query.order_by(ControlEvent.created_at.desc(), ControlEvent.id.desc()).limit(limit)
    else:
        if len(ids) > 500 or len(set(ids)) != len(ids):
            raise HTTPException(409, "Invalid audit delivery manifest")
        query = query.where(ControlEvent.id.in_(ids))
    rows = {row.id: row for row in await session.scalars(query)}
    if ids is not None and set(ids) != set(rows):
        raise HTTPException(409, "Incomplete audit history")
    if not rows:
        return []
    policy = await policy_for(session, org)
    if not policy:
        raise HTTPException(409, "Audit policy unavailable")
    ordered = ids if ids is not None else rows.keys()
    return [_verified(rows[uid], policy) for uid in ordered]


def _issued(org: str):
    # Expand manifests inside Postgres. Binding every prior ID broke exports at ~33k events.
    return (
        select(
            func.jsonb_array_elements_text(AuditDelivery.event_ids).label("event_id"),
            AuditDelivery.id.label("delivery_id"),
            AuditDelivery.acknowledged_at.is_not(None).label("ack"),
        )
        .where(AuditDelivery.org_id == org)
        .subquery()
    )


def _delivery_ref(org: str, key: str) -> str:
    return sha256(f"{org}:{key}".encode()).hexdigest()


async def _receipt(
    session: AsyncSession,
    policy: TenantPolicy,
    delivery: AuditDelivery,
    actor: int,
    action: str,
) -> None:
    # Delivery receipts use the existing transaction journal. Enqueuing each receipt
    # into the stream it acknowledges would give even an idle organization an infinite backlog.
    principal = audit_reference(policy, f"user:{actor}")
    await append_audit_entry(
        session,
        actor,
        action,
        "audit_delivery",
        _delivery_ref(policy.org_id, delivery.id),
        {
            "count": len(delivery.event_ids),
            "digest": delivery.digest,
            "manifest": sha256(json.dumps(delivery.event_ids).encode()).hexdigest(),
            "policy_version": policy.version,
            "principal": principal,
        },
        org_id=policy.org_id,
        user_email=principal,
    )
    await session.flush()


async def _history(session: AsyncSession, org: str, offset: int) -> tuple[list[dict], bool]:
    page = list(
        await session.scalars(
            select(AuditDelivery)
            .filter_by(org_id=org)
            .order_by(AuditDelivery.created_at.desc(), AuditDelivery.id.desc())
            .offset(offset)
            .limit(26)
        )
    )
    if not page:
        return [], False
    policy = await policy_for(session, org)
    if not policy:
        raise HTTPException(409, "Audit policy unavailable")
    refs = {_delivery_ref(org, row.id): row for row in page[:25]}
    acknowledgments = {}
    for record in await session.scalars(
        select(AuditLog).where(
            AuditLog.org_id == org,
            AuditLog.action == "monitor.acknowledged",
            AuditLog.resource_type == "audit_delivery",
            AuditLog.resource_id.in_(list(refs)),
        )
    ):
        if record.resource_id is None or record.user_id is None:
            continue
        ref = record.resource_id
        actor = audit_reference(policy, f"user:{record.user_id}")
        detail = record.detail_json or {}
        if (
            ref in acknowledgments
            or detail.get("digest") != refs[ref].digest
            or detail.get("principal") != actor
            or detail.get("count") != len(refs[ref].event_ids)
            or refs[ref].acknowledged_at is None
        ):
            raise HTTPException(409, "Audit acknowledgment does not match the delivery")
        acknowledgments[ref] = actor
    return [
        {
            "id": row.id,
            "count": len(row.event_ids),
            "digest": row.digest,
            "created_at": row.created_at,
            "requested_by": audit_reference(policy, f"user:{row.requested_by}"),
            "acknowledged_at": row.acknowledged_at,
            "acknowledged_by": acknowledgments.get(ref),
        }
        for ref, row in refs.items()
    ], len(page) > 25


async def _check_receipts(session: AsyncSession, org: str) -> None:
    # A changed manifest could silently replace an acknowledged event with an
    # unexported one without changing the count. Compare the independent journal.
    # Both serializers place one space after each comma in an array of ASCII ULIDs.
    def checksum(value):
        return func.encode(func.sha256(func.convert_to(value, "UTF8")), "hex")

    d = AuditDelivery
    j = AuditLog
    inconsistent = (
        select(j.id)
        .outerjoin(d, (d.org_id == j.org_id) & (j.resource_id == checksum(d.org_id + ":" + d.id)))
        .where(
            j.org_id == org,
            j.resource_type == "audit_delivery",
            j.action.in_(("monitor.prepared", "monitor.acknowledged")),
            or_(
                d.id.is_(None),
                j.detail_json["digest"].astext.is_distinct_from(d.digest),
                j.detail_json["manifest"].astext.is_distinct_from(checksum(d.event_ids.cast(Text))),
                (j.action == "monitor.prepared") & (j.user_id != d.requested_by),
                (j.action == "monitor.acknowledged") & d.acknowledged_at.is_(None),
            ),
        )
        .limit(1)
    )
    if await session.scalar(inconsistent) is not None:
        raise HTTPException(409, "Audit delivery differs from the recorded receipt")


async def _counts(session: AsyncSession, org: str) -> dict:
    await _check_receipts(session, org)
    issued = _issued(org)
    history = select(ControlEvent.id).where(ControlEvent.org_id == org).subquery()
    counts = (
        await session.execute(
            select(
                func.count(history.c.id.distinct()),
                func.count(issued.c.event_id),
                func.count(issued.c.event_id.distinct()),
                func.count().filter(issued.c.ack),
                func.count().filter(history.c.id.is_(None)),
            ).select_from(history.join(issued, history.c.id == issued.c.event_id, full=True))
        )
    ).one()
    recorded, assigned, distinct, acknowledged, missing = counts
    if missing or assigned != distinct:
        raise HTTPException(409, "Delivery history has missing or repeated event identifiers")
    return {
        "recorded": recorded,
        "acknowledged": acknowledged,
        "pending": assigned - acknowledged,
        "queued": recorded - assigned,
    }


async def monitor(session: AsyncSession, org: str, limit: int, event_id: str | None, offset: int) -> dict:
    await lock_key(session, "audit", org)
    counts = await _counts(session, org)
    deliveries, more = await _history(session, org, offset)
    items = await events(session, org, limit=limit, event_id=event_id)
    delivery = None
    if event_id and items:
        issued = _issued(org)
        match = (
            await session.execute(
                select(issued.c.delivery_id, issued.c.ack).where(issued.c.event_id == event_id)
            )
        ).one_or_none()
        if match:
            delivery = {"id": match.delivery_id, "acknowledged": match.ack}
    return {
        "items": items,
        "delivery": delivery,
        "counts": counts,
        "deliveries": deliveries,
        "has_more": more,
    }


async def export(
    session: AsyncSession,
    org: str,
    actor: int,
    command_id: str,
    version: int,
    *,
    acknowledge: str | None = None,
) -> dict:
    await lock_key(session, "audit", org)
    delivery = await session.get(AuditDelivery, (org, command_id))
    if not delivery and acknowledge:
        raise HTTPException(404, "Unknown audit delivery")
    policy = await policy_for(session, org, lock=True)
    if not policy or version != policy.version:
        raise HTTPException(409, "The audit policy changed. Reload and recover the delivery.")
    if not delivery or acknowledge:
        await _counts(session, org)
    else:
        await _check_receipts(session, org)
    if not delivery:
        pending = await session.scalar(select(AuditDelivery).filter_by(org_id=org, acknowledged_at=None))
        if pending:
            raise HTTPException(409, "Acknowledge the outstanding export before starting another")
        issued = _issued(org)
        ids = list(
            await session.scalars(
                select(ControlEvent.id)
                .where(
                    ControlEvent.org_id == org,
                    ControlEvent.id.not_in(select(issued.c.event_id)),
                )
                .order_by(ControlEvent.created_at, ControlEvent.id)
                .limit(500)
            )
        )
        batch = await events(session, org, ids=ids)
        delivery = AuditDelivery(
            org_id=org,
            id=command_id,
            requested_by=actor,
            event_ids=ids,
            digest=digest({"events": batch}),
        )
        session.add(delivery)
        await _receipt(session, policy, delivery, actor, "monitor.prepared")
    else:
        batch = await events(session, org, ids=delivery.event_ids)
        if digest({"events": batch}) != delivery.digest:
            raise HTTPException(409, "Delivery digest changed")
    if acknowledge:
        if acknowledge != delivery.digest:
            raise HTTPException(409, "Delivery digest mismatch")
        if not delivery.acknowledged_at:
            delivery.acknowledged_at = now()
            await _receipt(session, policy, delivery, actor, "monitor.acknowledged")
    return {
        "id": delivery.id,
        "events": batch,
        "digest": delivery.digest,
        "acknowledged_at": delivery.acknowledged_at,
    }


def csv_bytes(batch: list[dict]) -> bytes:
    columns = (*_Event.model_fields, "digest")
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(columns)
    for row in batch:
        writer.writerow([safe_cell(row.get(column)) for column in columns])
    return output.getvalue().encode()
