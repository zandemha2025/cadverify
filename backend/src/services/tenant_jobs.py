"""Recheck the original tenant and submitting identity at legacy job boundaries."""
from __future__ import annotations

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src.services.tenant_processors import restricted


async def permitted(session: AsyncSession, org: str, user: int, key: int | None = None) -> bool:
    if restricted():
        return False
    # A job remains in the submitting organization. Switching an active workspace
    # doesn't move it. A removed member, disabled key or newly restricted tenant
    # cannot deliver queued work. Keep the same row under a read lock until commit.
    return bool(await session.scalar(text("""
        SELECT true FROM memberships m JOIN users u ON u.id=m.user_id
        WHERE m.org_id=:org AND m.user_id=:user AND u.is_active
          AND m.org_role IN ('member','admin') AND u.role IN ('analyst','admin','superadmin')
          AND COALESCE((
            SELECT p.profile->>'mode' IS NOT DISTINCT FROM 'standard'
               AND p.profile->>'incident_hold' IS NOT DISTINCT FROM 'false'
            FROM tenant_policies p WHERE p.org_id=m.org_id FOR SHARE
          ),true)
          AND (:key=0 OR EXISTS (
            SELECT 1 FROM api_keys k LEFT JOIN tenant_policies p ON p.org_id=k.org_id
            WHERE k.id=:key AND k.user_id=m.user_id AND k.org_id=m.org_id AND k.revoked_at IS NULL
              AND (k.expires_at IS NULL OR k.expires_at > now()) AND k.scope IS DISTINCT FROM 'read'
              AND (p.profile->>'max_key_days' IS NULL OR
                  (k.scope='read_write' AND k.expires_at <= k.created_at
                       + make_interval(days => (p.profile->>'max_key_days')::int) + interval '1 second'))
            FOR SHARE OF k
          ))
        FOR SHARE OF u,m
    """), {"org": org, "user": user, "key": key or 0}))
