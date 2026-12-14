"""Check memory disclosures use the actual sizing boundary and recent worker reports."""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, Mock, call

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from src.api import uploads
from src.auth.require_api_key import AuthedUser, require_api_key
from src.jobs import arq_backend, heartbeat
from src.services import stored_check_service as sizing

MIB = 1024**2
NOW = datetime(2026, 1, 2, tzinfo=timezone.utc)
FORMATS = ("step", "iges", "stl", "stl_ascii")
PART = "/api/v1/uploads/capabilities?purpose=part"


def _need(kind, size):
    # Only the header and length enter the server's estimate.
    class Header(bytes):
        def __len__(self):
            return size

    if kind == "stl":
        assert (size - 84) % 50 == 0
        data = Header(bytes(80) + ((size - 84) // 50).to_bytes(4, "little"))
    else:
        data = Header(b"solid part")
    suffix = "stl" if kind == "stl_ascii" else kind
    need, basis = sizing.estimate_memory_bytes_for_data(data, f"part.{suffix}")
    assert basis["format"] == kind
    return need


@pytest.mark.parametrize("budget", [64 * MIB, 165 * MIB, 902 * MIB, int(0.6 * 2 * 1024**3), 5000 * MIB])
def test_reported_boundary_fits_and_next_size_does_not(budget):
    for kind in FORMATS:
        limit = sizing.largest_checkable_bytes(kind, budget)
        if not limit:
            assert _need(kind, 134 if kind == "stl" else 1) > budget
            continue
        assert limit >= (134 if kind == "stl" else 1)
        assert _need(kind, limit) <= budget
        assert _need(kind, limit + (50 if kind == "stl" else 1)) > budget


def test_impossible_budget_explains_the_refusal_without_inventing_a_size():
    message = sizing.too_heavy_message(165 * MIB, {"format": "stl"}, 64 * MIB)
    assert message == (
        "This file needs about 165 MB of memory to check. "
        "No STL file fits the current memory budget. Nothing was charged."
    )


@pytest.fixture
def reports(monkeypatch):
    monkeypatch.setenv("REDIS_URL", "redis://unused.invalid")
    monkeypatch.setenv("WORKER_HEARTBEAT_KEY", "test:heartbeat")
    monkeypatch.setenv("WORKER_HEARTBEAT_TTL_SECONDS", "120")
    monkeypatch.setenv("WORKER_HEARTBEAT_STALE_SECONDS", "90")
    monkeypatch.setenv("CHECK_MEMORY_BUDGET_MB", "3072")
    monkeypatch.setenv("OBJECT_STORE_BACKEND", "local")
    monkeypatch.setenv("RELEASE", "test")
    monkeypatch.setattr(uploads, "effective_plan", AsyncMock(return_value="trial"))
    monkeypatch.setattr(heartbeat, "_now", lambda: NOW)
    redis = Mock(set=AsyncMock(), zrangebyscore=AsyncMock(return_value=[]))
    redis.pipeline.return_value.execute = AsyncMock()
    monkeypatch.setattr(arq_backend, "get_arq_pool", AsyncMock(return_value=redis))
    return redis


def _client(role="analyst"):
    app = FastAPI()
    app.include_router(uploads.router)
    app.dependency_overrides[require_api_key] = lambda: AuthedUser(
        user_id=1, api_key_id=1, key_prefix="test", role=role,
    )
    return TestClient(app)


def test_only_authorized_part_capabilities_include_memory_limits(reports, monkeypatch):
    monkeypatch.setenv("MAX_UPLOAD_MB", "100")
    assert _client("viewer").get(PART).status_code == 403
    client = _client()
    assert "check_limits" not in client.get("/api/v1/uploads/capabilities").json()
    assert client.get("/api/v1/uploads/capabilities?purpose=invalid").status_code == 422
    reports.zrangebyscore.assert_not_awaited()
    body = client.get(PART).json()
    assert body["purpose"] == "part" and body["resumable"] and body["checksum_required"]
    assert body["check_limits"] == {
        "web": {k: min(100 * MIB, sizing.largest_checkable_bytes(k, 3072 * MIB)) for k in FORMATS},
        "worker": None,
    }


def test_lower_request_cap_can_send_an_otherwise_small_part_to_the_worker(reports, monkeypatch):
    monkeypatch.setenv("MAX_UPLOAD_MB", "2")
    reports.zrangebyscore.return_value = [(str(3072 * MIB).encode(), NOW.timestamp())]
    limits = _client().get(PART).json()["check_limits"]
    assert limits["web"] == dict.fromkeys(FORMATS, 2 * MIB)
    assert limits["worker"]["step"] > 2 * MIB


@pytest.mark.parametrize("revision", [None, "7f2a" * 10], ids=["unversioned", "release"])
def test_worker_reports_group_equal_budgets_and_publish_the_smallest_recent_one(reports, monkeypatch, revision):
    monkeypatch.setenv("PROOFSHAPE_BUILD_ID", revision or "unknown")
    entries = {}
    expected_ticks = []
    pipe = reports.pipeline.return_value
    for mb, age in [(1024, 15), (4096, 3), (4096, 0)]:
        monkeypatch.setenv("CHECK_MEMORY_BUDGET_MB", str(mb))
        stamp = NOW - timedelta(seconds=age)
        assert asyncio.run(heartbeat.write_heartbeat(reports, now=stamp)) == stamp.isoformat()
        expected_ticks.append(call("test:heartbeat", stamp.isoformat(), ex=120))
        if revision:
            expected_ticks.append(call("test:heartbeat:build", f"{stamp.isoformat()}|{revision}", ex=120))
        key, mapping = pipe.zadd.call_args.args
        entries.update(mapping)
        assert key != "test:heartbeat"
        assert pipe.expire.call_args.args == (key, 90)
        assert pipe.zremrangebyscore.call_args.args == (key, "-inf", stamp.timestamp() - 90)
    assert reports.set.await_args_list == expected_ticks
    assert pipe.execute.await_count == 3
    assert len(entries) == 2
    monkeypatch.setenv("CHECK_MEMORY_BUDGET_MB", "8192")
    reports.zrangebyscore.return_value = [(b.encode(), ts) for b, ts in entries.items()]
    limits = _client().get(PART).json()["check_limits"]
    assert reports.zrangebyscore.call_args.args[0] == key
    assert limits["worker"] == {k: sizing.largest_checkable_bytes(k, 1024 * MIB) for k in FORMATS}
    assert limits["web"]["step"] > 20 * MIB > limits["worker"]["step"] > 0


def test_zero_capacity_is_distinct_from_stale_or_truncated_reports(reports, monkeypatch):
    monkeypatch.setenv("WORKER_HEARTBEAT_TTL_SECONDS", "20")
    client = _client()
    reports.zrangebyscore.return_value = [(b"67108864", NOW.timestamp() - 19)]
    assert client.get(PART).json()["check_limits"]["worker"] == dict.fromkeys(FORMATS, 0)
    reports.zrangebyscore.return_value = [(b"67108864", NOW.timestamp() - 20)]
    assert client.get(PART).json()["check_limits"]["worker"] is None
    reports.zrangebyscore.return_value = [(str(n * MIB), NOW.timestamp()) for n in range(100, 165)]
    assert client.get(PART).json()["check_limits"]["worker"] is None


@pytest.mark.parametrize("entry", [
    (b"67108864", NOW.timestamp() - 91),
    (b"67108864", NOW.timestamp() + 1),
    (b"67108864", float("nan")),
    (b"0", NOW.timestamp()),
    (b"-1234", NOW.timestamp()),
    (b"1" * 100, NOW.timestamp()),
    (b"\xff", NOW.timestamp()),
    (b"1.9", NOW.timestamp()),
    (b"bad",),
])
def test_suspect_worker_reports_leave_the_limit_unknown(reports, entry):
    reports.zrangebyscore.return_value = [entry]
    assert _client().get(PART).json()["check_limits"]["worker"] is None


def test_redis_failure_or_no_configuration_never_substitutes_web_budget(reports, monkeypatch):
    client = _client()
    reports.zrangebyscore.side_effect = ConnectionError()
    assert client.get(PART).json()["check_limits"]["worker"] is None
    reports.zrangebyscore.assert_awaited_once()
    monkeypatch.delenv("REDIS_URL")
    assert client.get(PART).json()["check_limits"]["worker"] is None
    reports.zrangebyscore.assert_awaited_once()


def test_redis_timeout_does_not_block_capabilities(reports):
    async def delayed(*args, **kwargs):
        await asyncio.sleep(2)
        return [(b"67108864", NOW.timestamp())]

    reports.zrangebyscore.side_effect = delayed
    assert _client().get(PART).json()["check_limits"]["worker"] is None
    reports.zrangebyscore.assert_awaited_once()
