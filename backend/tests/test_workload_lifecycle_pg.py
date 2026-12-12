"""Run small synthetic uploads and saved-part jobs against a disposable PostgreSQL."""

from __future__ import annotations

import asyncio
import gzip
import os
import threading
from pathlib import Path

import pytest
import trimesh
from sqlalchemy import text
from src.db.engine import get_session_factory
from src.jobs import stored_check_tasks as tasks
from src.services import (
    compute_budget,
    direct_upload_service,
    part_archive,
    tenant_workload,
)

from tests import test_big_file_check_e2e as uploaded
from tests import test_kept_part_jobs_pg as kept

world = uploaded.world
kept_world = kept.world

pytestmark = [
    pytest.mark.asyncio,
    pytest.mark.skipif(not os.getenv("DATABASE_URL", "").startswith("postgresql"), reason="needs migrated PostgreSQL"),
]


@pytest.fixture(autouse=True)
def capacity(monkeypatch):
    monkeypatch.setenv("CAD_TENANT_SLOTS", "1")
    monkeypatch.setenv("CAD_TENANT_MEMORY_MB", "180")
    monkeypatch.setenv("COMPUTE_SLOTS", "2")
    monkeypatch.setenv("COMPUTE_MEMORY_BUDGET_MB", "512")
    monkeypatch.setattr(compute_budget, "_BUDGET", compute_budget.ComputeBudget())


async def _queue(world, owner, name, data):
    async with uploaded._client(world["app"], world["users"][owner]) as client:
        upload = await uploaded._upload(client, name, data)
        result = await client.post("/api/v1/checks", json={"direct_upload_id": upload["upload_id"], "qty": "5"})
        assert result.status_code == 202, result.text
        return result.json()["check_id"]


async def _status(world, owner, job):
    async with uploaded._client(world["app"], world["users"][owner]) as client:
        result = await client.get(f"/api/v1/checks/{job}")
        assert result.status_code == 200, result.text
        return result.json()


async def _leases(org):
    return await kept._count("SELECT count(*) FROM workload_leases WHERE tenant=:key", key=tenant_workload.tenant_key(org))


async def _accounted(world, owner):
    usage = await uploaded._usage(world["users"][owner])
    return usage["used"], usage["reserved"]


async def _cancel(worker):
    worker.cancel()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(worker, timeout=5)


async def test_tenant_cap_is_an_uncharged_size_refusal_before_kept_bytes(kept_world, monkeypatch):
    monkeypatch.setenv("CAD_TENANT_MEMORY_MB", "64")
    monkeypatch.setenv("CHECK_MEMORY_BUDGET_MB", "512")
    reads = kept._count_reads(monkeypatch)
    uid = kept_world["uid"]
    async with uploaded._client(kept_world["app"], uid) as client:
        digest = kept_world["parts"]["solid"]
        queued = await client.post(f"/api/v1/parts/{digest}/recheck?qty=5")
        assert queued.status_code == 202
        key = queued.json()["check_id"]
        result = await tasks.run_stored_check({"pool": kept_world["pool"]}, key)
        status = (await client.get("/api/v1/checks/" + key)).json()
    assert result == {"ok": False, "code": "CHECK_TOO_LARGE"}
    assert status["memory"]["budget_bytes"] == 64 * compute_budget.MB < status["memory"]["need_bytes"]
    assert "tenant" in status["error"]["message"].lower()
    assert status["error"]["charged"] is False
    assert not status["requeued_for_room"] and reads["n"] == 0
    assert await _leases(kept_world["org"]) == 0


@pytest.mark.parametrize("stage", ["download", "unpack"])
async def test_cancel_before_file_handoff_removes_late_scratch(world, monkeypatch, stage):
    data = uploaded._stl(seed=19)
    if stage == "download":
        owner, function = direct_upload_service, "download_to_bounded_tempfile"
        key = await _queue(world, "work", "stand.stl", data)
    else:
        owner, function = part_archive, "unpack_part"
        key = await _queue(world, "work", "stand.stl.gz", gzip.compress(data))
    real = getattr(owner, function)
    started, finish, returned = threading.Event(), threading.Event(), threading.Event()
    files = []

    def pause(*args, **kwargs):
        result = real(*args, **kwargs)
        files.append(Path(result if stage == "download" else result.path))
        started.set()
        finish.wait(12)
        returned.set()
        return result

    monkeypatch.setattr(owner, function, pause)
    worker = asyncio.create_task(tasks.run_stored_check({}, key))
    try:
        assert await asyncio.to_thread(started.wait, 3)
        assert files[0].is_file()
        await _cancel(worker)
        status = await _status(world, "work", key)
        assert status["error"]["code"] == "CHECK_INTERRUPTED" and status["error"]["charged"] is False
        assert (await uploaded._upload_row(status["upload_id"])).storage_cleaned_at
        assert await _accounted(world, "work") == (0, 0)
        assert await _leases(world["orgs"]["main"]) == 0
    finally:
        finish.set()
        if not worker.done():
            await _cancel(worker)
    assert await asyncio.to_thread(returned.wait, 3)
    for _ in range(50):
        if not files[0].exists():
            break
        await asyncio.sleep(.01)
    try:
        assert not files[0].exists()
    finally:
        files[0].unlink(missing_ok=True)


async def test_cancel_after_permit_commit_immediately_returns_the_slot(world, monkeypatch):
    org = world["orgs"]["main"]
    saved = asyncio.Event()
    allocate = tenant_workload._change

    async def pause(*args, **kwargs):
        await allocate(*args, **kwargs)
        saved.set()
        await asyncio.Event().wait()

    with tenant_workload.tenant_scope(org):
        with monkeypatch.context() as delayed:
            delayed.setattr(tenant_workload, "_change", pause)
            worker = asyncio.create_task(tenant_workload.acquire(1024))
            await asyncio.wait_for(saved.wait(), 3)
            assert await _leases(org) == 1
            await _cancel(worker)
        try:
            assert await _leases(org) == 0
            async with compute_budget.hold(1024):
                assert await _leases(org) == 1
            assert await _leases(org) == 0
        finally:
            async with get_session_factory()() as db, db.begin():
                await db.execute(text("DELETE FROM workload_leases WHERE tenant=:key"),
                                 {"key": tenant_workload.tenant_key(org)})


async def test_mixed_queue_refusal_cancellation_duplicate_and_other_tenant_progress(world, monkeypatch):
    monkeypatch.setenv("CHECK_MEMORY_BUDGET_MB", "512")
    async with get_session_factory()() as db, db.begin():
        await db.execute(text("UPDATE users SET plan='trial' WHERE id=:id"), {"id": world["users"]["stranger"]})
    main, other = world["orgs"]["main"], world["orgs"]["other"]
    ctx = {"pool": world["pool"]}
    first = await _queue(world, "work", "stand.stl", uploaded._stl(seed=15))
    next_up = await _queue(world, "work", "tray.stl", uploaded._stl(seed=16))
    ball = trimesh.creation.icosphere(subdivisions=5, radius=20).export(file_type="stl")
    oversized = await _queue(world, "stranger", "ball.stl", ball)
    normal = await _queue(world, "stranger", "block.stl", uploaded._stl(seed=17))
    entered = asyncio.Event()
    stage = tasks._Progress.stage

    async def pause(progress, name, **extra):
        await stage(progress, name, **extra)
        if progress.job_ulid == first and name == "measuring":
            entered.set()
            await asyncio.Event().wait()

    monkeypatch.setattr(tasks._Progress, "stage", pause)
    worker = asyncio.create_task(tasks.run_stored_check(ctx, first))
    try:
        await asyncio.wait_for(entered.wait(), 5)
        assert await _leases(main) == 1 and await _accounted(world, "work") == (0, 1)
        assert await tasks.run_stored_check(ctx, next_up) == {"requeued": True, "times": 1}
        waiting = await _status(world, "work", next_up)
        assert waiting["status"] == "queued" and waiting["waiting_for_room"]
        denied = await tasks.run_stored_check(ctx, oversized)
        refusal = await _status(world, "stranger", oversized)
        assert await _accounted(world, "stranger") == (0, 0)
        assert await asyncio.wait_for(tasks.run_stored_check(ctx, normal), 20) == {"ok": True}
        completed = await _status(world, "stranger", normal)
        assert completed["status"] == "done" and completed["cost_decision_id"]
        assert await _accounted(world, "stranger") == (1, 0)
        assert await _leases(main) == 1 and await _leases(other) == 0
    finally:
        await _cancel(worker)
    stopped = await _status(world, "work", first)
    assert stopped["error"]["code"] == "CHECK_INTERRUPTED" and stopped["error"]["charged"] is False
    assert await _leases(main) == 0
    assert await _accounted(world, "work") == (0, 0)
    assert denied == {"ok": False, "code": "CHECK_TOO_LARGE"}
    assert refusal["memory"]["budget_bytes"] == 180 * compute_budget.MB < refusal["memory"]["need_bytes"]
    assert "tenant" in refusal["error"]["message"].lower() and refusal["error"]["charged"] is False
    assert not refusal["waiting_for_room"] and not refusal["requeued_for_room"]
    outcomes = await asyncio.gather(*(tasks.run_stored_check(ctx, next_up) for _ in range(2)))
    assert {"ok": True} in outcomes and {"skipped": True} in outcomes
    resumed = await _status(world, "work", next_up)
    assert resumed["status"] == "done" and resumed["cost_decision_id"] and not resumed["waiting_for_room"]
    for status in (refusal, stopped, completed, resumed):
        assert (await uploaded._upload_row(status["upload_id"])).storage_cleaned_at
    for owner in ("work", "stranger"):
        assert await _accounted(world, owner) == (1, 0)
        uid = world["users"][owner]
        assert await kept._count("SELECT count(*) FROM cost_decisions WHERE user_id=:u", u=uid) == 1
    assert await _leases(main) == await _leases(other) == 0
    snapshot = compute_budget.budget().snapshot()
    assert snapshot["used_bytes"] == snapshot["used_slots"] == snapshot["waiting"] == 0
