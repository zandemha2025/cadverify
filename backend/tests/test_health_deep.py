"""Tests for /health/deep -- strict dependency health with honest degradation.

Same infra-free mocking pattern as test_health.py (patch the Postgres engine
and redis.asyncio.from_url). Asserts:
  * healthy path reports healthy with a real worker heartbeat age + queue depth;
  * a DOWN dependency (Redis unreachable / Postgres down / stale worker) yields
    a structured 503 body -- never a 500, never a fabricated green.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from httpx import ASGITransport, AsyncClient

from main import app


def _mock_pg_ok(versions=("0076_release_monitor",)):
    mock_conn = AsyncMock()
    result = MagicMock()
    result.scalars.return_value.all.return_value = list(versions) if versions is not None else []
    mock_conn.execute = AsyncMock(
        side_effect=[MagicMock(), result if versions is not None else PermissionError()]
    )
    mock_cm = AsyncMock()
    mock_cm.__aenter__ = AsyncMock(return_value=mock_conn)
    mock_cm.__aexit__ = AsyncMock(return_value=False)
    mock_engine = MagicMock()
    mock_engine.connect = MagicMock(return_value=mock_cm)
    return patch("src.db.engine.get_engine", return_value=mock_engine)


def _mock_redis(
    *,
    ping_ok=True,
    heartbeat_age_seconds=5,
    worker_build=None,
    arq_key_present=False,
    queue_depth=3,
):
    r = AsyncMock()
    if ping_ok:
        r.ping = AsyncMock()
    else:
        r.ping = AsyncMock(side_effect=Exception("connection refused"))

    if heartbeat_age_seconds is None:
        r.get = AsyncMock(return_value=None)
    else:
        stamp = (
            datetime.now(timezone.utc) - timedelta(seconds=heartbeat_age_seconds)
        ).isoformat()
        companion = f"{stamp}|{worker_build}" if worker_build else None
        r.get = AsyncMock(side_effect=[stamp, companion])

    r.exists = AsyncMock(return_value=1 if arq_key_present else 0)
    r.zcard = AsyncMock(return_value=queue_depth)
    r.aclose = AsyncMock()
    return patch("redis.asyncio.from_url", return_value=r)


async def _get_deep(headers: dict[str, str] | None = None):
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        return await client.get("/health/deep", headers=headers)


@pytest.mark.asyncio
async def test_deep_health_is_hidden_without_production_token(monkeypatch):
    monkeypatch.setenv("PRODUCTION_DEEP_HEALTH_AUTH_REQUIRED", "1")
    monkeypatch.setenv("DEEP_HEALTH_TOKEN", "h" * 32)

    response = await _get_deep()

    assert response.status_code == 404
    assert response.json() == {"detail": "Not found"}


@pytest.mark.asyncio
async def test_deep_health_accepts_constant_time_token_header(monkeypatch):
    monkeypatch.setenv("PRODUCTION_DEEP_HEALTH_AUTH_REQUIRED", "1")
    monkeypatch.setenv("DEEP_HEALTH_TOKEN", "h" * 32)
    monkeypatch.delenv("REDIS_URL", raising=False)
    monkeypatch.delenv("RELEASE", raising=False)

    with _mock_pg_ok():
        response = await _get_deep(
            {"X-CadVerify-Health-Token": "h" * 32}
        )

    assert response.status_code == 200


@pytest.mark.asyncio
async def test_deep_healthy_reports_all_deps(monkeypatch):
    monkeypatch.delenv("DEEP_HEALTH_TOKEN", raising=False)
    monkeypatch.delenv("PRODUCTION_DEEP_HEALTH_AUTH_REQUIRED", raising=False)
    monkeypatch.setenv("REDIS_URL", "redis://localhost:6379")
    monkeypatch.delenv("RELEASE", raising=False)
    monkeypatch.setenv("PROOFSHAPE_BUILD_ID", "b" * 40)
    with _mock_pg_ok(), _mock_redis(heartbeat_age_seconds=5, worker_build="c" * 40, queue_depth=7):
        resp = await _get_deep()
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "ok"
    checks = data["checks"]
    assert data["version"] == "b" * 40
    assert checks["postgres"]["ok"] is True
    assert checks["postgres"]["schema_revision"] == "0076_release_monitor"
    assert checks["worker"]["build_id"] == "c" * 40
    assert checks["redis"]["ok"] is True
    assert checks["worker"]["state"] == "ok"
    assert checks["worker"]["heartbeat_age_seconds"] == 5
    assert checks["queue"]["depth"] == 7
    assert checks["object_store"]["expected"] is False


@pytest.mark.asyncio
@pytest.mark.parametrize("versions", [None, (), ("0071_workload", "other"), ("bad value",)])
async def test_deep_missing_or_ambiguous_version_cannot_certify_a_release(monkeypatch, versions):
    monkeypatch.setenv("REDIS_URL", "redis://localhost:6379")
    with _mock_pg_ok(versions), _mock_redis():
        response = await _get_deep()
    assert response.status_code == 200
    checks = response.json()["checks"]
    assert checks["postgres"]["schema_revision"] is None
    assert checks["worker"]["state"] == "ok"
    assert checks["worker"]["build_id"] is None


@pytest.mark.asyncio
async def test_deep_worker_stale_when_heartbeat_old(monkeypatch):
    """A present-but-old heartbeat is 'stale', never 'ok'."""
    monkeypatch.setenv("REDIS_URL", "redis://localhost:6379")
    monkeypatch.delenv("RELEASE", raising=False)
    monkeypatch.delenv("WORKER_STRICT_HEALTH", raising=False)
    with _mock_pg_ok(), _mock_redis(heartbeat_age_seconds=100000):
        resp = await _get_deep()
    data = resp.json()
    # Not strict -> still 200 overall, but worker honestly reported stale.
    assert resp.status_code == 200
    assert data["checks"]["worker"]["state"] == "stale"


@pytest.mark.asyncio
async def test_deep_worker_unknown_when_no_heartbeat(monkeypatch):
    monkeypatch.setenv("REDIS_URL", "redis://localhost:6379")
    monkeypatch.delenv("RELEASE", raising=False)
    with _mock_pg_ok(), _mock_redis(heartbeat_age_seconds=None, arq_key_present=False):
        resp = await _get_deep()
    data = resp.json()
    assert data["checks"]["worker"]["state"] == "unknown"
    assert data["checks"]["worker"]["heartbeat_age_seconds"] is None


@pytest.mark.asyncio
async def test_deep_worker_strict_degrades_when_stale(monkeypatch):
    monkeypatch.setenv("REDIS_URL", "redis://localhost:6379")
    monkeypatch.setenv("WORKER_STRICT_HEALTH", "1")
    monkeypatch.delenv("RELEASE", raising=False)
    with _mock_pg_ok(), _mock_redis(heartbeat_age_seconds=None):
        resp = await _get_deep()
    assert resp.status_code == 503
    data = resp.json()
    assert data["status"] == "degraded"
    assert data["checks"]["worker"]["state"] == "unknown"
    assert data["checks"]["worker"]["strict"] is True


@pytest.mark.asyncio
async def test_deep_degraded_when_redis_down(monkeypatch):
    """Redis expected but unreachable -> 503 with a structured body (not 500)."""
    monkeypatch.setenv("REDIS_URL", "redis://broken:6379")
    monkeypatch.delenv("RELEASE", raising=False)
    with _mock_pg_ok(), _mock_redis(ping_ok=False):
        resp = await _get_deep()
    assert resp.status_code == 503
    data = resp.json()
    assert data["status"] == "degraded"
    assert data["checks"]["redis"]["ok"] is False
    assert data["checks"]["redis"]["error"]  # a reason is reported
    assert data["checks"]["worker"]["state"] == "unavailable"
    assert data["checks"]["queue"]["depth"] is None


@pytest.mark.asyncio
async def test_deep_degraded_when_postgres_down(monkeypatch):
    monkeypatch.setenv("REDIS_URL", "redis://localhost:6379")
    monkeypatch.delenv("RELEASE", raising=False)
    with patch("src.db.engine.get_engine", side_effect=Exception("no db")), _mock_redis():
        resp = await _get_deep()
    assert resp.status_code == 503
    data = resp.json()
    assert data["checks"]["postgres"]["ok"] is False
    assert data["checks"]["postgres"]["error"]


@pytest.mark.asyncio
async def test_deep_redis_not_expected_is_ok(monkeypatch):
    """No REDIS_URL, no RELEASE -> async tier not expected -> 200, redis false."""
    monkeypatch.delenv("REDIS_URL", raising=False)
    monkeypatch.delenv("RELEASE", raising=False)
    with _mock_pg_ok():
        resp = await _get_deep()
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "ok"
    assert data["checks"]["redis"]["ok"] is False
    assert data["checks"]["redis"]["expected"] is False
    assert data["checks"]["worker"]["state"] == "unavailable"


@pytest.mark.asyncio
async def test_deep_production_storage_is_a_real_health_gate(monkeypatch):
    monkeypatch.setenv("REDIS_URL", "redis://localhost:6379")
    monkeypatch.setenv("PRODUCTION_STORAGE_REQUIRED", "1")
    monkeypatch.setenv("OBJECT_STORE_BACKEND", "s3")
    store = MagicMock()
    store.healthcheck.side_effect = RuntimeError("bucket unavailable")
    with (
        _mock_pg_ok(),
        _mock_redis(),
        patch("src.storage.get_object_store", return_value=store),
    ):
        resp = await _get_deep()
    assert resp.status_code == 503
    check = resp.json()["checks"]["object_store"]
    assert check == {
        "ok": False,
        "expected": True,
        "backend": "s3",
        "error": "RuntimeError",
        # Region and per-write KMS encryption come from configuration (neither set here).
        "region": None,
        "encryption": None,
    }


@pytest.mark.asyncio
async def test_deep_production_storage_passes_when_bucket_is_reachable(monkeypatch):
    monkeypatch.setenv("REDIS_URL", "redis://localhost:6379")
    monkeypatch.setenv("PRODUCTION_STORAGE_REQUIRED", "1")
    monkeypatch.setenv("OBJECT_STORE_BACKEND", "s3")
    store = MagicMock()
    with (
        _mock_pg_ok(),
        _mock_redis(),
        patch("src.storage.get_object_store", return_value=store),
    ):
        resp = await _get_deep()
    assert resp.status_code == 200
    assert resp.json()["checks"]["object_store"]["ok"] is True
    store.healthcheck.assert_called_once_with()


@pytest.mark.asyncio
async def test_health_version_tracks_build_id_not_stale_release(monkeypatch):
    """The version field must report the deployed commit, not a stale RELEASE."""
    from src.api.health import _release_label

    sha = "a" * 40
    for var in ("PROOFSHAPE_BUILD_ID", "RENDER_GIT_COMMIT", "GITHUB_SHA", "CI_COMMIT_SHA"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("RELEASE", "very-old-label")
    monkeypatch.setenv("RENDER_GIT_COMMIT", sha)
    assert _release_label() == sha


@pytest.mark.asyncio
async def test_health_version_falls_back_to_release_without_sha(monkeypatch):
    from src.api.health import _release_label

    for var in ("PROOFSHAPE_BUILD_ID", "RENDER_GIT_COMMIT", "GITHUB_SHA", "CI_COMMIT_SHA"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("RELEASE", "v9")
    assert _release_label() == "v9"


@pytest.mark.asyncio
async def test_health_version_defaults_to_dev(monkeypatch):
    from src.api.health import _release_label

    for var in ("PROOFSHAPE_BUILD_ID", "RENDER_GIT_COMMIT", "GITHUB_SHA", "CI_COMMIT_SHA", "RELEASE"):
        monkeypatch.delenv(var, raising=False)
    assert _release_label() == "dev"
