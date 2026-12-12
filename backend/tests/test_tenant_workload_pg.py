"""Cross-process CAD capacity. Tests use only synthetic scopes and private PostgreSQL."""
from __future__ import annotations

import asyncio
import os
import sys
import threading
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
import trimesh
from fastapi import HTTPException
from sqlalchemy import text

from src.db.engine import get_session_factory
from src.services import compute_budget as cb
from tests.test_kept_part_jobs_pg import _client, _count, _count_reads, world

pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(
    not os.environ.get("DATABASE_URL", "").startswith("postgresql"), reason="requires migrated PostgreSQL")]


async def test_shared_parse_uses_one_tenant_permit_and_respects_another_tenants_limit(monkeypatch):
    from src.api import routes
    from src.parsers import parse_pool
    from src.services.tenant_workload import acquire, tenant_key, tenant_scope

    monkeypatch.setenv("CAD_TENANT_SLOTS", "1")
    monkeypatch.setenv("CAD_TENANT_MEMORY_MB", "2048")
    monkeypatch.setattr(routes, "is_step_supported", lambda: True)
    monkeypatch.setattr(parse_pool, "_warm_shared_pool", AsyncMock())
    org, busy = uuid4().hex, uuid4().hex
    data = b"ISO-10303-21;\nHEADER;\nENDSEC;\n" + uuid4().hex.encode() + b" " * 64
    started, finish = asyncio.Event(), asyncio.Event()
    calls = 0

    async def dispatch(_data, _suffix):
        nonlocal calls
        calls += 1
        started.set()
        await finish.wait()
        return trimesh.creation.box()

    async def leases():
        async with get_session_factory()() as db:
            return (await db.execute(text(
                "SELECT tenant,bytes FROM workload_leases WHERE tenant IN (:a,:b)"),
                {"a": tenant_key(org), "b": tenant_key(busy)})).all()

    monkeypatch.setattr(parse_pool, "submit_async", dispatch)
    with tenant_scope(busy):
        permit = await acquire(1024)
        assert permit
    with tenant_scope(org):
        tasks = [asyncio.create_task(routes._parse_mesh_async(data, "x.step")) for _ in range(2)]
    try:
        await asyncio.wait_for(started.wait(), 3)
        assert sorted(await leases()) == sorted([
            (tenant_key(org), cb.need_for_data(data, "x.step")), (tenant_key(busy), 1024)])
        with tenant_scope(busy), pytest.raises(cb.ComputeBusy):
            # A different tenant must acquire its own permit even with identical bytes.
            await asyncio.wait_for(routes._parse_mesh_async(data, "x.step"), 2)
    finally:
        finish.set()
        await asyncio.gather(*tasks, return_exceptions=True)
        permit.release()
        await permit.drain()
    assert len({id(task.result()[0]) for task in tasks}) == 2 and calls == 1
    assert not await leases()


async def test_two_workers_cancel_growth_timeout_and_release(monkeypatch):
    from src.services.tenant_workload import tenant_scope, tenant_key

    monkeypatch.setenv("CAD_TENANT_SLOTS", "1")
    monkeypatch.setenv("CAD_TENANT_MEMORY_MB", "4")
    org = uuid4().hex
    started, finish = threading.Event(), threading.Event()

    def job():
        started.set()
        finish.wait(12)

    async def external():
        # One new interpreter and its own process budget, on the same DB.
        proc = await asyncio.create_subprocess_exec(sys.executable, "-c", """
import asyncio
import os
from src.services import compute_budget as cb
from src.services.tenant_workload import tenant_scope
async def work():
    with tenant_scope(os.environ['SYNTHETIC_SCOPE']):
        try:
            async with cb.hold(1024):
                print("accepted")
        except cb.ComputeBusy:
            print("busy")
asyncio.run(work())
""", env={**os.environ, "SYNTHETIC_SCOPE": org}, stdout=asyncio.subprocess.PIPE)
        stdout, _ = await proc.communicate()
        assert proc.returncode == 0
        return stdout.decode().strip().splitlines()[-1]

    async def used():
        async with get_session_factory()() as db:
            return await db.scalar(text("SELECT count(*) FROM workload_leases WHERE tenant=:key"),
                                   {"key": tenant_key(org)})

    with tenant_scope(org):
        task = asyncio.create_task(cb.run_within_budget(job, need_bytes=1024))
        try:
            assert await asyncio.to_thread(started.wait, 2)
            assert await used() == 1
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
            assert await external() == "busy"
            with pytest.raises(cb.ComputeBusy):
                async with cb.hold(1024):
                    pytest.fail("cancelled but still running")
            with tenant_scope(uuid4().hex):
                assert await cb.run_within_budget(lambda: 17, need_bytes=1024) == 17
        finally:
            finish.set()
        for _ in range(100):
            if not await used():
                break
            await asyncio.sleep(.02)
        assert not await used()
        with pytest.raises(HTTPException) as exc:
            async with cb.hold(8 * cb.MB):
                pytest.fail("oversized job")
        assert exc.value.status_code == 413
        async with cb.hold(1024, provisional=True):
            with pytest.raises(HTTPException) as exc:
                await cb.size_to_mesh(100000, 10000000, "synthetic.stl")
            assert exc.value.status_code == 413
        assert not await used()
        assert await external() == "accepted"
        assert not await used()


async def test_duplicate_kept_task_and_exhausted_requeues_are_uncharged(world, monkeypatch):
    from src.jobs.stored_check_tasks import run_stored_check
    from src.services.tenant_workload import acquire, tenant_scope

    monkeypatch.setenv("CAD_TENANT_SLOTS", "1")
    monkeypatch.setenv("CAD_TENANT_MEMORY_MB", "8192")
    reads = _count_reads(monkeypatch)
    org, uid, digest = world["org"], world["uid"], world["parts"]["solid"]
    async with _client(world["app"], uid) as buyer:
        url = f"/api/v1/parts/{digest}/recheck?material_class=aluminum&qty="
        key = (await buyer.post(url + "25")).json()["check_id"]
        result = await asyncio.gather(*(run_stored_check({"pool": world["pool"]}, key) for _ in range(2)))
        assert {"ok": True} in result and {"skipped": True} in result
        assert reads["n"] == 1
        too_many = (await buyer.post(url + "27")).json()["check_id"]
        with tenant_scope(org):
            permit = await acquire(1024)
            assert permit
            try:
                for i in range(1, 5):
                    result = await run_stored_check({"pool": world["pool"]}, too_many)
                    if i <= 3:
                        assert result == {"requeued": True, "times": i}
                    else:
                        assert result == {"ok": False, "code": "CHECK_BUSY"}
            finally:
                permit.release()
                await permit.drain()
        status = (await buyer.get("/api/v1/checks/" + too_many)).json()
        assert status["status"] == "failed" and not status["error"]["charged"]
    assert reads["n"] == 1 and await _count("SELECT count(*) FROM trial_checks WHERE user_id=:u", u=uid) == 0


@pytest.mark.parametrize("policy", [{"mode": "restricted"}, {"incident_hold": True}])
async def test_policy_changed_after_queue_refuses_before_any_source_read(world, monkeypatch, policy):
    from src.jobs.stored_check_tasks import run_stored_check
    from src.db.engine import get_session_factory
    from src.db.tenant_controls import TenantPolicy

    reads = _count_reads(monkeypatch)
    uid, digest = world["uid"], world["parts"]["solid"]
    async with _client(world["app"], uid) as buyer:
        check = (await buyer.post(f"/api/v1/parts/{digest}/recheck?material_class=aluminum&qty=17")).json()["check_id"]
        async with get_session_factory()() as db, db.begin():
            db.add(TenantPolicy(org_id=world["org"], version=1, audit_salt=os.urandom(32), retention={},
                                profile={"mode": "standard", "incident_hold": False, **policy}))
        result = await run_stored_check({"pool": world["pool"]}, check)
        assert result == {"ok": False, "code": "ACCESS_WITHDRAWN"}
        assert reads["n"] == 0
        assert await _count("SELECT count(*) FROM trial_checks WHERE user_id=:u", u=uid) == 0
        assert await _count("SELECT count(*) FROM cost_decisions WHERE user_id=:u", u=uid) == 0
