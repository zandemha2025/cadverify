"""Serialize a tenant policy switch against writes without serializing ordinary writers."""
from fastapi import HTTPException
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.db.usages import UsageTransition


async def mode(session: AsyncSession, org: str, *, lock=False) -> str:
    if lock:
        await session.execute(text("SELECT pg_advisory_xact_lock_shared(hashtextextended(:key, 0))"),
                              {"key": "usage-transition\x1f" + org})
    return await session.scalar(select(UsageTransition.mode).where(
        UsageTransition.org_id == org).order_by(UsageTransition.sequence.desc()).limit(1)) or "individual"


async def require_change_allowed(session: AsyncSession, org: str, *, legacy=False) -> None:
    state = await mode(session, org, lock=True)
    if state == "frozen":
        raise HTTPException(503, "Usage changes are paused. Replay or roll back the migration journal.")
    if legacy and state == "enabled":
        raise HTTPException(409, {"code": "usage_required", "usage_ids": [],
                                  "message": "Register a usage before changing this file."})
