"""Durable notification inbox service.

Notifications are workflow state, not audit history. Producers emit idempotent
rows beside domain mutations; readers mark rows read per user. Source-of-truth
records remain the domain tables.
"""
from __future__ import annotations

from datetime import datetime, timezone
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Optional, cast

from fastapi import HTTPException
from sqlalchemy import Row, and_, case, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from ulid import ULID

from src.db.models import Membership, Notification, NotificationRead

VALID_DESTS = {"records", "calibration", "verify"}
VALID_SEVERITIES = {"pass", "cond", "info"}
VALID_STATUSES = {"open", "resolved"}


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _clean_dest(dest: str) -> str:
    return dest if dest in VALID_DESTS else "verify"


def _clean_severity(severity: str) -> str:
    return severity if severity in VALID_SEVERITIES else "info"


def _visible_to(user_id: int, api_key_id: int = 0):
    """Rows ``user_id`` may see: no ``audience_role``, or one at or below their role
    in the notification's org (viewer < member < admin). An audience nobody
    recognises is shown to nobody; a non-member sees only audience-less rows
    (and the org filter already limits them to their active org)."""
    caller_role = (
        select(Membership.org_role)
        .where(Membership.user_id == user_id, Membership.org_id == Notification.org_id)
        .correlate(Notification)
        .limit(1)
        .scalar_subquery()
    )
    caller_rank = case((caller_role == "admin", 3), (caller_role == "member", 2),
                       (caller_role == "viewer", 1), else_=0)
    needed = case((Notification.audience_role == "admin", 3), (Notification.audience_role == "member", 2),
                  (Notification.audience_role == "viewer", 1), else_=99)
    from src.db.models import CostDecision
    from src.db.usages import PartUsage, UsageGrant
    from src.services.usage_access import live_grants

    owner_access = (select(UsageGrant.id)
        .join(PartUsage, and_(PartUsage.org_id == UsageGrant.org_id, PartUsage.id == UsageGrant.usage_id))
        .join(Membership, and_(Membership.org_id == UsageGrant.org_id, Membership.id == UsageGrant.membership_id,
                               Membership.user_id == user_id))
        .where(UsageGrant.org_id == Notification.org_id, UsageGrant.usage_id == Notification.source_id,
               PartUsage.owner == user_id, UsageGrant.user_id == user_id, UsageGrant.action == "read",
               UsageGrant.api_key_id == api_key_id, *live_grants(_now()))
        .correlate(Notification).exists())
    cost = CostDecision.__table__.c
    hidden_cost = (select(PartUsage.id)
        .join(CostDecision.__table__, and_(cost.org_id == PartUsage.org_id, cost.mesh_hash == PartUsage.mesh_hash))
        .where(PartUsage.org_id == Notification.org_id, PartUsage.design_id.is_not(None),
               cost.ulid == Notification.source_id).correlate(Notification).exists())
    return and_(or_(Notification.audience_role.is_(None), caller_rank >= needed),
                or_(Notification.source_type != "usage", owner_access),
                or_(Notification.source_type != "cost_decision", ~hidden_cost))


def _source(source_type: Optional[str], source_id: Optional[str]) -> tuple[str, str]:
    st = (source_type or "manual").strip() or "manual"
    sid = (source_id or st).strip() or st
    return st[:120], sid[:240]


async def emit_notification(
    session: AsyncSession,
    *,
    org_id: str,
    kind: str,
    title: str,
    body: str = "",
    dest: str = "verify",
    severity: str = "info",
    source_type: Optional[str] = None,
    source_id: Optional[str] = None,
    actor_user_id: Optional[int] = None,
    audience_role: Optional[str] = None,
    metadata: Optional[dict[str, Any]] = None,
) -> Notification:
    """Create or reopen/update an idempotent notification row.

    ``audience_role`` (``viewer`` | ``member`` | ``admin``) is the lowest org
    role that sees the notification (``_visible_to``); None: everyone in the org.
    """
    st, sid = _source(source_type, source_id)
    existing = (
        await session.execute(
            select(Notification).where(
                Notification.org_id == org_id,
                Notification.kind == kind,
                Notification.source_type == st,
                Notification.source_id == sid,
            )
        )
    ).scalars().first()
    if existing is None:
        row = Notification(
            ulid=str(ULID()),
            org_id=org_id,
            actor_user_id=actor_user_id,
            kind=kind,
            severity=_clean_severity(severity),
            status="open",
            audience_role=audience_role,
            title=title,
            body=body or "",
            dest=_clean_dest(dest),
            source_type=st,
            source_id=sid,
            metadata_json=metadata or None,
        )
        session.add(row)
        await session.flush()
        return row

    existing.actor_user_id = actor_user_id
    existing.severity = _clean_severity(severity)
    existing.status = "open"
    existing.audience_role = audience_role
    existing.title = title
    existing.body = body or ""
    existing.dest = _clean_dest(dest)
    existing.metadata_json = metadata or None
    existing.resolved_at = None
    await session.flush()
    return existing


async def resolve_by_source(
    session: AsyncSession,
    *,
    org_id: str,
    source_type: str,
    source_id: str,
    kind: Optional[str] = None,
) -> int:
    """Mark open notifications for a source resolved."""
    st, sid = _source(source_type, source_id)
    stmt = select(Notification).where(
        Notification.org_id == org_id,
        Notification.source_type == st,
        Notification.source_id == sid,
        Notification.status == "open",
    )
    if kind:
        stmt = stmt.where(Notification.kind == kind)
    rows = list((await session.execute(stmt)).scalars().all())
    when = _now()
    for row in rows:
        row.status = "resolved"
        row.resolved_at = when
    if rows:
        await session.flush()
    return len(rows)


async def list_notifications(
    session: AsyncSession,
    *,
    org_id: str,
    user_id: int,
    api_key_id: int = 0,
    status: str = "open",
    unread: bool = True,
    dismissed: bool = False,
    limit: int = 50,
    cursor: Optional[int] = None,
) -> tuple[
    list[Row[tuple[Notification, Optional[datetime], Optional[datetime]]]],
    bool,
]:
    """Return active or dismissed notifications plus per-user state."""
    stmt = (
        select(
            Notification,
            NotificationRead.read_at,
            NotificationRead.dismissed_at,
        )
        .outerjoin(
            NotificationRead,
            and_(
                NotificationRead.notification_id == Notification.id,
                NotificationRead.user_id == user_id,
            ),
        )
        .where(Notification.org_id == org_id, _visible_to(user_id, api_key_id))
    )
    if status != "all":
        if status not in VALID_STATUSES:
            raise HTTPException(status_code=400, detail="invalid notification status")
        stmt = stmt.where(Notification.status == status)
    if unread:
        stmt = stmt.where(NotificationRead.read_at.is_(None))
    if dismissed:
        stmt = stmt.where(NotificationRead.dismissed_at.is_not(None))
    else:
        stmt = stmt.where(NotificationRead.dismissed_at.is_(None))
    if cursor is not None:
        stmt = stmt.where(Notification.id < cursor)
    stmt = stmt.order_by(Notification.id.desc()).limit(limit + 1)
    # The outer join reads read_at as None for a notification this person hasn't
    # read; the select's row type can't say so.
    rows = cast(
        list[Row[tuple[Notification, Optional[datetime], Optional[datetime]]]],
        list((await session.execute(stmt)).all()),
    )
    return rows[:limit], len(rows) > limit


async def mark_read(
    session: AsyncSession,
    *,
    org_id: str,
    user_id: int,
    api_key_id: int = 0,
    notification_id: str,
) -> tuple[Notification, datetime, Optional[datetime]]:
    row = (
        await session.execute(
            select(Notification).where(
                Notification.org_id == org_id,
                Notification.ulid == notification_id,
                _visible_to(user_id, api_key_id),
            )
        )
    ).scalars().first()
    if row is None:
        raise HTTPException(status_code=404, detail="notification not found")
    existing = (
        await session.execute(
            select(NotificationRead).where(
                NotificationRead.notification_id == row.id,
                NotificationRead.user_id == user_id,
            )
        )
    ).scalars().first()
    if existing is None:
        existing = NotificationRead(
            notification_id=row.id,
            user_id=user_id,
            read_at=_now(),
        )
        session.add(existing)
        await session.flush()
    return row, existing.read_at, existing.dismissed_at


async def dismiss_notification(
    session: AsyncSession,
    *,
    org_id: str,
    user_id: int,
    api_key_id: int = 0,
    notification_id: str,
) -> tuple[Notification, datetime, datetime]:
    """Dismiss one notification for one user without changing org state."""
    row = (
        await session.execute(
            select(Notification).where(
                Notification.org_id == org_id,
                Notification.ulid == notification_id,
                _visible_to(user_id, api_key_id),
            )
        )
    ).scalars().first()
    if row is None:
        raise HTTPException(status_code=404, detail="notification not found")
    marker = (
        await session.execute(
            select(NotificationRead).where(
                NotificationRead.notification_id == row.id,
                NotificationRead.user_id == user_id,
            )
        )
    ).scalars().first()
    if marker is None:
        when = _now()
        marker = NotificationRead(
            notification_id=row.id,
            user_id=user_id,
            read_at=when,
            dismissed_at=when,
        )
        session.add(marker)
        await session.flush()
    elif marker.dismissed_at is None:
        marker.dismissed_at = _now()
        await session.flush()
    assert marker.dismissed_at is not None
    return row, marker.read_at, marker.dismissed_at


async def restore_notification(
    session: AsyncSession,
    *,
    org_id: str,
    user_id: int,
    api_key_id: int = 0,
    notification_id: str,
) -> tuple[Notification, Optional[datetime], None]:
    """Restore one user's dismissed notification, preserving its read state."""
    row = (
        await session.execute(
            select(Notification).where(
                Notification.org_id == org_id,
                Notification.ulid == notification_id,
                _visible_to(user_id, api_key_id),
            )
        )
    ).scalars().first()
    if row is None:
        raise HTTPException(status_code=404, detail="notification not found")
    marker = (
        await session.execute(
            select(NotificationRead).where(
                NotificationRead.notification_id == row.id,
                NotificationRead.user_id == user_id,
            )
        )
    ).scalars().first()
    if marker is None:
        return row, None, None
    if marker.dismissed_at is not None:
        marker.dismissed_at = None
        await session.flush()
    return row, marker.read_at, None


async def mark_all_read(
    session: AsyncSession,
    *,
    org_id: str,
    user_id: int,
    api_key_id: int = 0,
) -> tuple[int, Optional[datetime]]:
    rows = (
        await session.execute(
            select(Notification)
            .outerjoin(
                NotificationRead,
                and_(
                    NotificationRead.notification_id == Notification.id,
                    NotificationRead.user_id == user_id,
                ),
            )
            .where(
                Notification.org_id == org_id,
                Notification.status == "open",
                NotificationRead.id.is_(None),
                _visible_to(user_id, api_key_id),
            )
        )
    ).scalars().all()
    when = _now() if rows else None
    for row in rows:
        session.add(
            NotificationRead(
                notification_id=row.id,
                user_id=user_id,
                read_at=when,
            )
        )
    if rows:
        await session.flush()
    return len(rows), when


def quote_dollars(unit_cost: float) -> str:
    """Match the supplier price on the buyer's screen without rounding the stored quote."""
    amount = Decimal(str(unit_cost)).quantize(Decimal("0.000001"), rounding=ROUND_HALF_UP)
    whole, fraction = f"{amount:,f}".split(".")
    return f"${whole}.{fraction.rstrip('0').ljust(2, '0')}"


def _notification_text(row: Notification) -> tuple[str, str | None]:
    """Repair only the former two-decimal template at read time. Keep source text intact."""
    title, body = row.title, row.body
    if row.kind != "quote.received" or not isinstance(row.metadata_json, dict):
        return title, body
    price = row.metadata_json.get("unit_cost_usd")
    quantity = row.metadata_json.get("quantity")
    if not isinstance(price, (int, float)) or isinstance(price, bool):
        return title, body
    if not 0.0001 <= price <= 10_000_000:
        return title, body
    if type(quantity) is not int or not 1 <= quantity <= 2_147_483_647:
        return title, body
    rounded = f"${price:,.2f}"
    suffix = f" — {rounded} each at {quantity:,}"
    if not title.startswith("Unverified quote: ") or not title.endswith(suffix):
        return title, body
    precise = quote_dollars(price)
    if precise == rounded:
        return title, body
    title = f"{title.removesuffix(suffix)} — {precise} each at {quantity:,}"
    if body:
        start, match, end = body.rpartition(f" via share link, {rounded} per part at quantity {quantity:,}")
        if match:
            body = f"{start} via share link, {precise} per part at quantity {quantity:,}{end}"
    return title, body


def serialize_notification(
    row: Notification,
    *,
    read_at: Optional[datetime] = None,
    dismissed_at: Optional[datetime] = None,
) -> dict:
    title, body = _notification_text(row)
    return {
        "id": row.ulid,
        "kind": row.kind,
        "severity": row.severity,
        "status": row.status,
        "audience_role": row.audience_role,
        "title": title,
        "body": body,
        "dest": row.dest,
        "source_type": row.source_type,
        "source_id": row.source_id,
        "metadata": row.metadata_json or {},
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "resolved_at": row.resolved_at.isoformat() if row.resolved_at else None,
        "read_at": read_at.isoformat() if read_at else None,
        "is_read": read_at is not None,
        "dismissed_at": dismissed_at.isoformat() if dismissed_at else None,
        "is_dismissed": dismissed_at is not None,
    }
