"""A PostgreSQL capacity limit shared by web processes and CAD workers.

One permit per independent compute hold. Nested steps share their parent's
permit until its last thread returns. No file, account, project, or job names
are recorded. A dead worker's permit expires without requiring a sweeper.
"""
from __future__ import annotations

import asyncio
import contextvars
import hashlib
import logging
import os
from contextlib import contextmanager
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from src.db.engine import get_session_factory
from src.services.tenant_processors import restricted

_SCOPE = contextvars.ContextVar("cad_work_tenant", default="")
logger = logging.getLogger(__name__)
_TASKS: set[asyncio.Task] = set()
_LOCK = text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 71))")
MEMORY_LIMIT_MESSAGE = "This check exceeds the tenant memory limit. Nothing was charged."


def enabled() -> bool:
    return restricted() or "CAD_TENANT_SLOTS" in os.environ or "CAD_TENANT_MEMORY_MB" in os.environ


def tenant_key(org: str) -> str:
    return hashlib.sha256(("cad-work:" + org).encode()).hexdigest()


def current_key() -> str:
    """Partition shared work by the tenant that must pay for its permit."""
    return tenant_key(_SCOPE.get() or "unscoped")


@contextmanager
def tenant_scope(org: str):
    token = _SCOPE.set(org)
    try:
        yield
    finally:
        _SCOPE.reset(token)


def limits() -> tuple[int, int]:
    try:
        slots = int(os.getenv("CAD_TENANT_SLOTS", "2"))
        capacity = int(os.getenv("CAD_TENANT_MEMORY_MB", "2048")) * 1024 * 1024
        if slots < 1 or capacity < 1:
            raise ValueError
    except ValueError:
        raise HTTPException(503, "Tenant workload limits are misconfigured") from None
    return slots, capacity


def capacity_status() -> dict:
    if not enabled():
        return {"state": "off"}
    try:
        slots, capacity = limits()
    except HTTPException:
        return {"state": "invalid"}
    return {"state": "enabled", "slots": slots, "memory_mib": capacity // (1024 * 1024)}


def job_memory_budget(worker_bytes: int) -> int:
    """The hard limit for a single job, independent of other running work."""
    return min(worker_bytes, limits()[1]) if enabled() else worker_bytes


async def _change(key: str, uid: str, need: int, *, resize: bool = False) -> None:
    from src.services.compute_budget import ComputeBusy

    slots, capacity = limits()
    if need > capacity:
        raise HTTPException(413, {"code": "CHECK_TOO_LARGE", "message": MEMORY_LIMIT_MESSAGE})
    try:
        async with get_session_factory()() as db, db.begin():
            params = {"key": key, "uid": uid, "need": need}
            await db.execute(_LOCK, params)
            await db.execute(text("DELETE FROM workload_leases WHERE tenant=:key AND expires_at<=now()"), params)
            used, total = (await db.execute(text(
                "SELECT count(*), coalesce(sum(bytes),0) FROM workload_leases WHERE tenant=:key AND id<>:uid"),
                params)).one()
            if used >= slots or total + need > capacity:
                raise ComputeBusy()
            if resize:
                if not await db.scalar(text(
                    "UPDATE workload_leases SET bytes=:need WHERE tenant=:key AND id=:uid RETURNING id"), params):
                    raise ComputeBusy()
            else:
                await db.execute(text("INSERT INTO workload_leases (id,tenant,bytes,expires_at) "
                                      "VALUES (:uid,:key,:need,now()+interval '2 minutes')"), params)
    except SQLAlchemyError as exc:
        raise ComputeBusy() from exc


async def _remove(key: str, uid: str) -> None:
    try:
        async with get_session_factory()() as db, db.begin():
            # A cancelled caller can leave while its transaction is still committing.
            await db.execute(_LOCK, {"key": key})
            await db.execute(text("DELETE FROM workload_leases WHERE tenant=:key AND id=:uid"),
                             {"key": key, "uid": uid})
    except SQLAlchemyError:
        logger.warning("CAD capacity reservation will expire")


class Permit:
    def __init__(self, key: str, uid: str):
        self.key, self.uid = key, uid
        self.loop = asyncio.get_running_loop()
        self.stopped = asyncio.Event()
        self.task = self.loop.create_task(self._maintain())
        _TASKS.add(self.task)
        self.task.add_done_callback(_TASKS.discard)

    async def resize(self, need: int) -> None:
        await _change(self.key, self.uid, need, resize=True)

    def release(self) -> None:
        # Executor threads can outlive a request cancelled by the browser.
        try:
            self.loop.call_soon_threadsafe(self.stopped.set)
        except RuntimeError:
            pass  # A stopped loop cannot renew its permit.

    async def drain(self) -> None:
        # Await durable release on normal completion. Abandoned executor threads
        # still own the permit and signal the maintenance task when they stop.
        if self.loop is asyncio.get_running_loop():
            await asyncio.shield(self.task)

    async def _maintain(self) -> None:
        try:
            while not self.stopped.is_set():
                try:
                    await asyncio.wait_for(self.stopped.wait(), timeout=20)
                except asyncio.TimeoutError:
                    try:
                        async with get_session_factory()() as db, db.begin():
                            await db.execute(text(
                                "UPDATE workload_leases SET expires_at=now()+interval '2 minutes' WHERE id=:id"),
                                {"id": self.uid})
                    except SQLAlchemyError:
                        logger.warning("Cannot renew CAD capacity reservation")
        finally:
            await _remove(self.key, self.uid)


async def acquire(need: int) -> Permit | None:
    if not enabled():
        return None
    key, uid = current_key(), uuid4().hex
    try:
        await _change(key, uid, max(0, need))
    except asyncio.CancelledError:
        await _remove(key, uid)
        raise
    return Permit(key, uid)
