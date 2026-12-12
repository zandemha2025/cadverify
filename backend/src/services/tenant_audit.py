"""Replayable, tenant-scoped audit exports with explicit downstream acknowledgement."""
from __future__ import annotations

import csv
import io

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.db.tenant_controls import AuditDelivery, ControlEvent
from src.services.tenant_controls import policy_for
from src.services.usage_access import lock_key, now
from src.services.usage_service import digest


async def events(session: AsyncSession, org: str, *, limit: int = 100, ids: list[str] | None = None) -> list[dict]:
    query = select(ControlEvent).where(ControlEvent.org_id == org)
    if ids is None:
        query = query.order_by(ControlEvent.created_at.desc(), ControlEvent.id.desc()).limit(limit)
    else:
        query = query.where(ControlEvent.id.in_(ids))
    rows = {row.id: row for row in await session.scalars(query)}
    if ids is not None and set(ids) != set(rows):
        raise HTTPException(409, "Incomplete audit history")
    result = []
    for event_id in ids if ids is not None else rows:
        row = rows[event_id]
        if row.digest != digest(row.payload):
            raise HTTPException(409, "Audit evidence changed")
        result.append({**row.payload, "digest": row.digest})
    return result


async def export(session: AsyncSession, org: str, actor: int, command_id: str, version: int,
                 *, acknowledge: str | None = None) -> dict:
    await lock_key(session, "audit", org)
    delivery = await session.get(AuditDelivery, (org, command_id))
    if not delivery:
        if acknowledge:
            raise HTTPException(404, "Unknown audit delivery")
        policy = await policy_for(session, org, lock=True)
        if not policy or version != policy.version:
            raise HTTPException(409, "Confirm the current policy version")
        pending = await session.scalar(select(AuditDelivery).filter_by(org_id=org, acknowledged_at=None))
        if pending:
            raise HTTPException(409, "Acknowledge the outstanding export before starting another")
        sent = await session.scalars(select(AuditDelivery.event_ids).where(AuditDelivery.org_id == org))
        done = [uid for batch in sent for uid in batch]
        ids = list(await session.scalars(select(ControlEvent.id).where(
            ControlEvent.org_id == org, ControlEvent.id.not_in(done)
        ).order_by(ControlEvent.created_at, ControlEvent.id).limit(500)))
        batch = await events(session, org, ids=ids)
        delivery = AuditDelivery(org_id=org, id=command_id, requested_by=actor, event_ids=ids,
                                 digest=digest({"events": batch}))
        session.add(delivery)
        await session.flush()
    else:
        batch = await events(session, org, ids=delivery.event_ids)
        if digest({"events": batch}) != delivery.digest:
            raise HTTPException(409, "Delivery digest changed")
    if acknowledge:
        if acknowledge != delivery.digest:
            raise HTTPException(409, "Delivery digest mismatch")
        if not delivery.acknowledged_at:
            delivery.acknowledged_at = now()
            await session.flush()
    return {"id": delivery.id, "events": batch, "digest": delivery.digest,
            "acknowledged_at": delivery.acknowledged_at}


def csv_bytes(batch: list[dict]) -> bytes:
    columns = ("id", "utc", "tenant", "actor_type", "principal", "scope", "resource", "revision",
               "action", "result", "reason", "policy_version", "correlation", "digest")
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(columns)
    for row in batch:
        values = [str(row[k]) if row.get(k) is not None else "" for k in columns]
        writer.writerow(["'" + value if value.lstrip().startswith(("=", "+", "-", "@")) else value for value in values])
    return output.getvalue().encode()
