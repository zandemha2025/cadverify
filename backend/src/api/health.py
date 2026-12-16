"""Health check endpoint with Postgres + Redis/async-tier probes.

Honesty invariant (F-ARCH-2): /health must never claim a dependency is healthy
when it is absent. The async tier (Redis + the arq worker) powers batch jobs,
reconstruction, magic-link signup, and signup rate limits. When it is *expected*
(a real REDIS_URL is configured, or we are running a released/production build)
but *absent*, the endpoint reports the truth and returns ``degraded`` (503).

Off-switch: ASYNC_STRICT_HEALTH=0 makes the async tier's absence non-fatal to
the overall status (it is still reported truthfully in the ``async`` block).
Worker gate: WORKER_STRICT_HEALTH=1 also treats a missing arq heartbeat as
degraded when Redis is reachable and the async tier is expected.
"""

from __future__ import annotations

import asyncio
import os
import re
import secrets

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from sqlalchemy import text

from src.config.release import build_id as _build_id

router = APIRouter()

_TRUTHY = {"1", "true", "yes", "on"}


def _flag(name: str, default: str) -> bool:
    return os.getenv(name, default).strip().lower() in _TRUTHY


def _release_label() -> str:
    """Deploy identity for the ``version`` field.

    ``build_id`` (the exact deployed commit) is the truth; the static
    ``RELEASE`` env var is only a fallback for environments that never set a
    commit SHA. Before this helper the field echoed ``RELEASE``, which could go
    stale for weeks when deploys shipped without touching the env var.
    """
    build_id = _build_id()
    if build_id != "unknown":
        return build_id
    return os.getenv("RELEASE", "dev")


@router.get("/health")
async def health_check():
    """Return 200 when healthy, 503 when degraded.

    Response shape::

        {
          "status": "ok" | "degraded",
          "version": "...",
          "postgres": bool,           # real probe
          "redis": bool,              # real probe (backward-compat top-level)
          "async": {
            "redis": bool,            # real probe
            "worker": "ok"|"unknown"|"unavailable",
            "expected": bool          # is the async tier expected in this env?
          },
          "reconstruction": {...}
        }
    """
    version = _release_label()
    build_id = _build_id()
    strict = _flag("ASYNC_STRICT_HEALTH", "1")
    worker_strict = _flag("WORKER_STRICT_HEALTH", "0")

    # Postgres probe
    postgres_ok = False
    try:
        from src.db.engine import get_engine

        engine = get_engine()
        async with engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
        postgres_ok = True
    except Exception:
        pass

    # Async tier: is it expected here, and is it actually reachable?
    redis_url = os.getenv("REDIS_URL")
    redis_configured = bool(redis_url) and redis_url != "memory://"
    # The async tier is "expected" when the operator configured a real Redis, or
    # when this is a released/production build (RELEASE set) where batch jobs,
    # reconstruction, and magic-link signup all require it.
    async_expected = redis_configured or bool(os.getenv("RELEASE"))

    redis_ok = False
    worker_state = "unavailable"
    if redis_configured:
        try:
            import redis.asyncio as aioredis

            r = aioredis.from_url(redis_url, socket_connect_timeout=2)
            try:
                await r.ping()
                redis_ok = True
                # Honest worker probe: arq workers heartbeat into a health-check
                # key with a short TTL. If it is present a worker is alive; if
                # not, we genuinely cannot confirm one (the API is not the
                # worker) -> "unknown", never a fabricated "ok".
                health_key = os.getenv("ARQ_HEALTH_KEY", "arq:queue:health-check")
                try:
                    worker_state = "ok" if await r.exists(health_key) else "unknown"
                except Exception:
                    worker_state = "unknown"
            finally:
                await r.aclose()
        except Exception:
            redis_ok = False
            worker_state = "unavailable"
    else:
        # No real Redis configured. Do NOT claim it is healthy.
        redis_ok = False
        worker_state = "unavailable"

    async_block = {
        "redis": redis_ok,
        "worker": worker_state,
        "expected": async_expected,
        "worker_strict": worker_strict,
    }

    # Honest reconstruction capability report (not a health gate: reconstruction
    # being unavailable in a zero-egress deployment is a valid, intended state).
    try:
        from src.services.reconstruction_service import (
            check_reconstruction_availability,
        )

        recon = check_reconstruction_availability()
        reconstruction = {
            "available": recon["available"],
            "backend": recon["effective_backend"],
            "egress": recon["egress"],
        }
    except Exception:
        reconstruction = {"available": False, "backend": "unknown", "egress": False}

    # Degraded when Postgres is down, or when the async tier is expected+strict
    # but unreachable. Worker "unknown" is honest uncertainty, not a failure, so
    # it does not gate status.
    async_degraded = strict and async_expected and not redis_ok
    worker_degraded = worker_strict and async_expected and redis_ok and worker_state != "ok"
    healthy = postgres_ok and not async_degraded
    healthy = healthy and not worker_degraded

    return JSONResponse(
        content={
            "status": "ok" if healthy else "degraded",
            "version": version,
            "build_id": build_id,
            "postgres": postgres_ok,
            "redis": redis_ok,
            "async": async_block,
            "reconstruction": reconstruction,
        },
        status_code=200 if healthy else 503,
    )


def _object_store_facts() -> dict:
    from src.api.deployment_facts import file_storage

    return file_storage()


@router.get("/health/deep")
async def health_deep(request: Request):
    """Strict dependency-level health with REAL probes and honest degradation.

    Unlike the fast ``/health`` liveness check, this reports each dependency's
    concrete state -- Postgres reachability, Redis reachability, arq worker
    liveness (via a real last-heartbeat age), and queue depth -- and returns
    503 when a *required* dependency is down. It NEVER reports a dependency as
    healthy when it is absent or unknown: a missing worker heartbeat is
    ``unknown``/``stale`` (never ``ok``), and an unreachable Redis is ``false``.

    Response shape::

        {
          "status": "ok" | "degraded",
          "version": "...",
          "checks": {
            "postgres": {"ok": bool, "error": str|None, "schema_revision": str|None},
            "redis":    {"ok": bool, "expected": bool, "configured": bool,
                          "error": str|None},
            "worker":   {"state": "ok"|"stale"|"unknown"|"unavailable",
                          "heartbeat_age_seconds": int|None, "build_id": str|None,
                          "stale_threshold_seconds": int, "strict": bool},
            "queue":    {"depth": int|None, "name": str}
          }
        }
    """
    expected_token = os.getenv("DEEP_HEALTH_TOKEN", "").strip()
    auth_required = _flag("PRODUCTION_DEEP_HEALTH_AUTH_REQUIRED", "0") or bool(
        expected_token
    )
    if auth_required:
        supplied_token = request.headers.get("X-CadVerify-Health-Token", "")
        if not expected_token or not secrets.compare_digest(
            supplied_token, expected_token
        ):
            # Hide the dependency surface instead of advertising an auth gate.
            return JSONResponse(content={"detail": "Not found"}, status_code=404)

    from datetime import datetime, timezone

    from src.jobs.heartbeat import (
        HEARTBEAT_STALE_SECONDS,
        classify_worker,
        read_heartbeat,
    )

    version = _release_label()
    strict = _flag("ASYNC_STRICT_HEALTH", "1")
    worker_strict = _flag("WORKER_STRICT_HEALTH", "0")

    # -- Postgres --
    pg_ok = False
    pg_err: str | None = None
    schema_revision: str | None = None
    try:
        from src.db.engine import get_engine

        engine = get_engine()
        async with engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
            # Report the connected database, never the head bundled with this
            # process. Read-only roles and mixed heads may lack a single answer.
            try:
                rows = await conn.execute(text("SELECT version_num FROM alembic_version LIMIT 2"))
                versions = rows.scalars().all()
                if len(versions) == 1 and re.fullmatch(r"[a-zA-Z0-9_]{1,32}", versions[0]):
                    schema_revision = versions[0]
            except Exception:
                schema_revision = None
        pg_ok = True
    except Exception as exc:  # noqa: BLE001
        pg_err = type(exc).__name__

    # -- Redis / worker / queue --
    redis_url = os.getenv("REDIS_URL")
    redis_configured = bool(redis_url) and redis_url != "memory://"
    async_expected = redis_configured or bool(os.getenv("RELEASE"))
    queue_name = os.getenv("ARQ_QUEUE_NAME", "arq:queue")
    arq_health_key = os.getenv("ARQ_HEALTH_KEY", "arq:queue:health-check")

    redis_ok = False
    redis_err: str | None = None
    heartbeat_age: int | None = None
    worker_build: str | None = None
    arq_key_present = False
    queue_depth: int | None = None

    if redis_configured:
        try:
            import redis.asyncio as aioredis

            r = aioredis.from_url(redis_url, socket_connect_timeout=2)
            try:
                await r.ping()
                redis_ok = True
                now = datetime.now(timezone.utc)
                heartbeat_age, worker_build = await read_heartbeat(r, now=now)
                try:
                    arq_key_present = bool(await r.exists(arq_health_key))
                except Exception:  # noqa: BLE001
                    arq_key_present = False
                try:
                    queue_depth = int(await r.zcard(queue_name))
                except Exception:  # noqa: BLE001
                    queue_depth = None
            finally:
                await r.aclose()
        except Exception as exc:  # noqa: BLE001
            redis_ok = False
            redis_err = type(exc).__name__
    else:
        redis_err = "not_configured"

    worker_state = classify_worker(
        redis_ok=redis_ok,
        heartbeat_age=heartbeat_age,
        arq_key_present=arq_key_present,
    )

    # -- Durable object storage --
    object_backend = os.getenv("OBJECT_STORE_BACKEND", "local").strip().lower()
    object_expected = (
        _flag("PRODUCTION_STORAGE_REQUIRED", "0") or object_backend == "s3"
    )
    object_ok = False
    object_err: str | None = None
    if object_expected:
        try:
            from src.storage import get_object_store

            store = get_object_store("health", default_root="/data/blobs/health")
            await asyncio.to_thread(store.healthcheck)
            object_ok = True
        except Exception as exc:  # noqa: BLE001
            object_err = type(exc).__name__

    # -- degradation (honest) --
    async_degraded = strict and async_expected and not redis_ok
    worker_degraded = (
        worker_strict and async_expected and redis_ok and worker_state != "ok"
    )
    healthy = pg_ok and not async_degraded and not worker_degraded
    healthy = healthy and (not object_expected or object_ok)

    body = {
        "status": "ok" if healthy else "degraded",
        "version": version,
        "checks": {
            "postgres": {"ok": pg_ok, "error": pg_err, "schema_revision": schema_revision},
            "redis": {
                "ok": redis_ok,
                "expected": async_expected,
                "configured": redis_configured,
                "error": redis_err,
            },
            "worker": {
                "state": worker_state,
                "build_id": worker_build,
                "heartbeat_age_seconds": heartbeat_age,
                "stale_threshold_seconds": HEARTBEAT_STALE_SECONDS,
                "strict": worker_strict,
            },
            "queue": {"depth": queue_depth, "name": queue_name},
            "object_store": {
                "ok": object_ok,
                "expected": object_expected,
                "backend": object_backend,
                "error": object_err,
                # From configuration (no bucket names or endpoints): the region
                # and whether every write is encrypted with a KMS key.
                "region": _object_store_facts()["region"],
                "encryption": _object_store_facts()["encryption"],
            },
        },
    }
    return JSONResponse(content=body, status_code=200 if healthy else 503)
