"""Notify customers in-app when previously valid release evidence lapses."""
from __future__ import annotations

import asyncio
import logging
from datetime import timedelta

from sqlalchemy import and_, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from src.db.engine import get_session_factory
from src.db.models import Membership, User
from src.db.supplier_evidence import SupplierContact, SupplierInvitation
from src.db.usages import PartUsage, UsageGrant, UsageReleaseWatch
from src.services import usage_access
from src.services.notification_service import resolve_by_source
from src.services.usage_service import alert_owner, digest

log = logging.getLogger(__name__)


async def schedule_watch(session: AsyncSession, org: str, uid: str) -> None:
    await session.execute(insert(UsageReleaseWatch).values(
        org_id=org, usage_id=uid, due_at=usage_access.now()).on_conflict_do_update(
            index_elements=["org_id", "usage_id"], set_={"due_at": usage_access.now()}))


async def _observe(session: AsyncSession, watch: UsageReleaseWatch) -> bool:
    from src.services.supplier_inbox import identity_hash
    from src.services.usage_reviews import _decisions

    org, uid = watch.org_id, watch.usage_id
    row = (await session.execute(usage_access.usage_rows(org).where(PartUsage.id == uid))).one()
    item = usage_access.usage_data(row, {})
    current = (await _decisions(session, org, {uid: item})).get(uid, [])
    losses = []
    now = usage_access.now()
    if current:
        active = current[0]
        if active["reason_code"] == "quality":
            losses.append(["quality", active["id"], active["quality"]])
        elif active["status"] == "expired" or active["reason_code"] in ("authority", "integrity"):
            losses.append(["approval", active["id"], active["blockers"]])
    grants = (select(UsageGrant.id).join(Membership, and_(
                Membership.id == UsageGrant.membership_id, Membership.org_id == org,
                Membership.user_id == UsageGrant.user_id)).join(User, User.id == UsageGrant.user_id)
              .where(UsageGrant.org_id == org, UsageGrant.usage_id == uid, UsageGrant.api_key_id == 0,
                     UsageGrant.action.in_(("read", "release")), *usage_access.live_grants(now),
                     Membership.org_role.in_(("admin", "member")), User.is_active.is_(True),
                     User.role.in_(("analyst", "admin"))))
    active_grants = set(await session.scalars(grants))
    query = (select(SupplierInvitation, SupplierContact, User)
             .join(SupplierContact, and_(SupplierContact.org_id == org, SupplierContact.id == SupplierInvitation.contact_id))
             .join(User, User.id == SupplierContact.recipient_id)
             .where(SupplierInvitation.org_id == org, SupplierInvitation.usage_id == uid,
                    SupplierInvitation.revoked_at.is_(None), SupplierContact.revoked_at.is_(None),
                    SupplierInvitation.state.not_in(("superseded", "withdrawn", "declined")))
             .order_by(SupplierInvitation.id))
    for invitation, contact, account in await session.execute(query):
        if invitation.expires_at <= now or contact.expires_at <= now:
            losses.append(["facility" if contact.expires_at <= now else "invitation", invitation.id])
        elif not account.is_active or contact.identity_hash != identity_hash(account):
            losses.append(["recipient", invitation.id])
        elif not active_grants.issuperset(invitation.manifest["issuer_grants"]):
            losses.append(["issuer", invitation.id])
    key = digest({"losses": losses}) if losses else None
    if key == watch.finding:
        return False
    watch.finding = key
    if not losses:
        await resolve_by_source(session, org_id=org, source_type="usage", source_id=uid, kind="usage.expiry")
        return False
    reason = {"quality": "Quality evidence changed or no longer covers the approved lot.",
              "approval": "Review authority, policy or approval validity changed.",
              "issuer": "The issuer's release authority ended.", "recipient": "The verified recipient changed.",
              "facility": "A supplier facility approval expired.", "invitation": "A supplier invitation expired."}
    await alert_owner(session, org, uid, None, item["version"], kind="usage.expiry",
                      reason=reason[losses[0][0]])
    return True


async def sweep_release_alerts(ctx: dict, *, limit: int = 24) -> dict:
    """Claim one usage per transaction. Authorization never waits for this scan to run."""
    checked = alerted = failed = 0
    for _ in range(min(24, max(0, limit))):
        async with get_session_factory()() as session:
            async with session.begin():
                await session.execute(text("SET LOCAL lock_timeout = '500ms'"))
                await session.execute(text("SET LOCAL statement_timeout = '3000ms'"))
                now = usage_access.now()
                due = (select(UsageReleaseWatch).join(PartUsage, and_(
                    PartUsage.org_id == UsageReleaseWatch.org_id, PartUsage.id == UsageReleaseWatch.usage_id))
                    .where(UsageReleaseWatch.due_at <= now)
                    .order_by(UsageReleaseWatch.due_at, UsageReleaseWatch.org_id, UsageReleaseWatch.usage_id)
                    .with_for_update(skip_locked=True).limit(1))
                watch = await session.scalar(due)
                if not watch:
                    break
                checked += 1
                watch.due_at = now + timedelta(minutes=5)
                try:
                    async with session.begin_nested(), asyncio.timeout(5):
                        notified = await _observe(session, watch)
                    alerted += int(notified)
                except Exception as exc:
                    failed += 1
                    watch.due_at = now + timedelta(minutes=1)
                    log.warning("release_check_failed type=%s", type(exc).__name__)
    return {"checked": checked, "alerted": alerted, "failed": failed}
