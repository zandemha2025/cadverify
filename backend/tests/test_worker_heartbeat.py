"""Tests for the lightweight arq worker heartbeat (src.jobs.heartbeat)."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, Mock, call

import pytest

from src.jobs import heartbeat


@pytest.mark.asyncio
async def test_write_heartbeat_sets_key_with_ttl(monkeypatch):
    monkeypatch.setenv("PROOFSHAPE_BUILD_ID", "developer-workspace")
    monkeypatch.setenv("WORKER_HEARTBEAT_KEY", "test:hb")
    monkeypatch.setenv("WORKER_HEARTBEAT_TTL_SECONDS", "42")
    redis = Mock(set=AsyncMock())
    redis.pipeline.return_value.execute = AsyncMock(side_effect=ConnectionError())
    now = datetime(2026, 7, 8, 12, 0, 0, tzinfo=timezone.utc)
    value = await heartbeat.write_heartbeat(redis, now=now)
    assert value == now.isoformat()
    redis.set.assert_awaited_once()
    args, kwargs = redis.set.call_args
    assert args[0] == "test:hb"
    assert args[1] == now.isoformat()
    assert kwargs["ex"] == 42


@pytest.mark.asyncio
async def test_read_heartbeat_age_recent(monkeypatch):
    monkeypatch.setenv("WORKER_HEARTBEAT_KEY", "test:hb")
    now = datetime(2026, 7, 8, 12, 0, 0, tzinfo=timezone.utc)
    written = (now - timedelta(seconds=12)).isoformat()
    redis = AsyncMock()
    redis.get = AsyncMock(return_value=written)
    age, build = await heartbeat.read_heartbeat(redis, now=now)
    assert build is None
    assert age == 12


@pytest.mark.asyncio
async def test_read_heartbeat_age_bytes_value(monkeypatch):
    now = datetime(2026, 7, 8, 12, 0, 0, tzinfo=timezone.utc)
    written = (now - timedelta(seconds=3)).isoformat().encode()
    redis = AsyncMock()
    redis.get = AsyncMock(return_value=written)
    age, build = await heartbeat.read_heartbeat(redis, now=now)
    assert build is None
    assert age == 3


@pytest.mark.asyncio
async def test_read_heartbeat_age_absent_is_none():
    redis = AsyncMock()
    redis.get = AsyncMock(return_value=None)
    assert await heartbeat.read_heartbeat(redis) == (None, None)


@pytest.mark.asyncio
async def test_read_heartbeat_age_unparseable_is_none():
    redis = AsyncMock()
    redis.get = AsyncMock(return_value="not-a-timestamp")
    assert await heartbeat.read_heartbeat(redis) == (None, None)


def test_classify_worker_states():
    # redis down -> unavailable regardless of anything else
    assert heartbeat.classify_worker(
        redis_ok=False, heartbeat_age=1, arq_key_present=True
    ) == "unavailable"
    # fresh heartbeat -> ok
    assert heartbeat.classify_worker(
        redis_ok=True, heartbeat_age=5, arq_key_present=False, stale_seconds=90
    ) == "ok"
    # old heartbeat -> stale (never fabricated ok)
    assert heartbeat.classify_worker(
        redis_ok=True, heartbeat_age=1000, arq_key_present=False, stale_seconds=90
    ) == "stale"
    # no heartbeat but arq key present -> ok (coarse fallback)
    assert heartbeat.classify_worker(
        redis_ok=True, heartbeat_age=None, arq_key_present=True
    ) == "ok"
    # no heartbeat, no arq key -> unknown (honest uncertainty)
    assert heartbeat.classify_worker(
        redis_ok=True, heartbeat_age=None, arq_key_present=False
    ) == "unknown"


@pytest.mark.asyncio
async def test_worker_heartbeat_cron_writes(monkeypatch):
    monkeypatch.setenv("PROOFSHAPE_BUILD_ID", "unknown")
    redis = Mock(set=AsyncMock())
    redis.pipeline.return_value.execute = AsyncMock()
    await heartbeat.worker_heartbeat({"redis": redis})
    redis.set.assert_awaited_once()


@pytest.mark.asyncio
async def test_worker_heartbeat_cron_no_redis_is_safe():
    # Must not raise if redis is missing from ctx.
    await heartbeat.worker_heartbeat({})


@pytest.mark.asyncio
async def test_worker_revision_belongs_to_the_matching_heartbeat(monkeypatch):
    monkeypatch.setenv("WORKER_HEARTBEAT_KEY", "test:worker")
    monkeypatch.setenv("WORKER_HEARTBEAT_TTL_SECONDS", "42")
    monkeypatch.delenv("PROOFSHAPE_BUILD_ID", raising=False)
    sha = "1b2e" * 10
    monkeypatch.setenv("RENDER_GIT_COMMIT", sha)
    redis = Mock(set=AsyncMock(), get=AsyncMock())
    redis.pipeline.return_value.execute = AsyncMock()
    now = datetime(2026, 7, 8, 12, 0, 0, tzinfo=timezone.utc)
    stamp = await heartbeat.write_heartbeat(redis, now=now)
    assert redis.set.await_args_list == [
        call("test:worker", stamp, ex=42),
        call("test:worker:build", f"{stamp}|{sha}", ex=42),
    ]

    redis.pipeline.return_value.execute.assert_awaited_once()

    # A new API must read the worker's identity from Redis, even during a split rollout.
    monkeypatch.setenv("PROOFSHAPE_BUILD_ID", "2" * 40)
    store = {args[0]: args[1].encode() for args, _ in redis.set.await_args_list}
    redis.get.side_effect = store.get
    assert await heartbeat.read_heartbeat(redis, now=now + timedelta(seconds=4)) == (4, sha)
    store["test:worker"] = (now + timedelta(seconds=1)).isoformat().encode()
    assert await heartbeat.read_heartbeat(redis, now=now + timedelta(seconds=4)) == (3, None)


@pytest.mark.asyncio
@pytest.mark.parametrize("seconds", [-1, heartbeat.HEARTBEAT_STALE_SECONDS + 1])
async def test_future_or_stale_stamp_cannot_confirm_a_deploy(seconds):
    redis = AsyncMock()
    now = datetime.now(timezone.utc)
    stamp = (now - timedelta(seconds=seconds)).isoformat()
    redis.get.side_effect = [stamp, stamp + "|" + "a" * 40]
    age, build = await heartbeat.read_heartbeat(redis, now=now)
    assert age == max(0, seconds)
    assert build is None


@pytest.mark.asyncio
@pytest.mark.parametrize("value", [None, "abc", "g" * 40, "f" * 40 + "\n", OSError()])
async def test_invalid_or_missing_build_preserves_a_legacy_heartbeat(value):
    redis = AsyncMock()
    now = datetime.now(timezone.utc)
    stamp = now.isoformat()
    raw = f"{stamp}|{value}" if isinstance(value, str) else value
    redis.get.side_effect = [stamp, raw]
    assert await heartbeat.read_heartbeat(redis, now=now) == (0, None)
