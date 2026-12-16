"""Only configured standard deployments may contact nonessential processors."""
from __future__ import annotations

import os
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession


def restricted() -> bool:
    return os.getenv("ENTERPRISE_RESTRICTED", "").strip().lower() not in {"", "0", "false", "no", "off"}


def destination_allowed(name: str) -> bool:
    if restricted() or name not in {"sms", "crm", "crash", "tracing", "analytics"}:
        return False
    return os.getenv("ENTERPRISE_PROCESSORS", "on").strip().lower() in {"on", "1", "true", "yes"}


# Membership in any protected workspace takes precedence, even after a workspace switch.
UNRESTRICTED_ACCOUNT = """
    NOT EXISTS (
        SELECT 1 FROM memberships AS m JOIN tenant_policies AS p ON p.org_id=m.org_id
        WHERE m.user_id=users.id AND
          (p.profile->>'mode'='restricted' OR p.profile->>'incident_hold'='true')
    )
"""


async def account_allowed(session: AsyncSession, user_id: int) -> bool:
    from sqlalchemy import text

    return bool(await session.scalar(text(
        "SELECT 1 FROM users WHERE id=:uid AND " + UNRESTRICTED_ACCOUNT), {"uid": user_id}))
