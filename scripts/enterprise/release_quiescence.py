"""One read-only observation from the API service, sent over a pinned SSH session.

Exit 0 means a complete reading, including busy readings. The caller must match
the commit and schema, keep intake paused and require drained() before each step.
No pair of samples can lock out producers or identify unsaved HTTP requests.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import sys
import time
from contextlib import redirect_stderr, redirect_stdout
from urllib.parse import parse_qsl, urlencode, urlsplit

QUEUE = "arq:queue"
SCHEMAS = ("0065_draft_editor", "0076_release_monitor")
PENDING = ("jobs", "batches", "batch_items", "webhooks", "uploads", "deletions")
COUNTS = ("queue_before", "queue_after", *PENDING)
FIELDS = {"v", "commit", "schema", "at_ms", *COUNTS}

# Use the same six durable sources on both sides of the migration. An unknown
# status is work, as is an organization deletion awaiting its final sweep.
SQL = """
SELECT
    (SELECT version_num FROM public.alembic_version) AS schema,
    floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint AS at_ms,
    (SELECT count(*) FROM public.jobs
     WHERE status IS NULL OR status NOT IN ('done', 'partial', 'failed')) AS jobs,
    (SELECT count(*) FROM public.batches
     WHERE status IS NULL OR status NOT IN ('completed', 'failed', 'cancelled')) AS batches,
    (SELECT count(*) FROM public.batch_items
     WHERE status IS NULL OR status NOT IN ('completed', 'failed', 'skipped', 'cancelled')) AS batch_items,
    (SELECT count(*) FROM public.webhook_deliveries
     WHERE status IS NULL OR status NOT IN ('delivered', 'failed')) AS webhooks,
    (SELECT count(*) FROM public.direct_uploads
     WHERE status IS NULL OR status NOT IN ('consumed', 'aborted', 'expired', 'failed')
        OR storage_cleaned_at IS NULL) AS uploads,
    (SELECT count(*) FROM public.data_deletions
     WHERE status IS NULL OR status NOT IN ('done', 'failed')
        OR (status = 'done' AND final_sweep_due_at IS NOT NULL)) AS deletions
WHERE NOT pg_is_in_recovery() AND current_setting('transaction_read_only') = 'on'
  AND current_setting('row_security') = 'off'
"""

# If PostgreSQL would filter any rows by tenant policy, fail the query rather
# than treating the visible subset as the entire database.
DB_SETTINGS = {
    "search_path": "pg_catalog",
    "default_transaction_read_only": "on",
    "row_security": "off",
    "lock_timeout": "1000",
    "statement_timeout": "4000",
    "idle_in_transaction_session_timeout": "5000",
}


def observed(report) -> bool:
    """Allow a bounded retry only for a complete, recent, known-format reading."""
    return (
        type(report) is dict and report.keys() == FIELDS
        and type(report["v"]) is int and report["v"] == 1
        and type(report["commit"]) is str
        and re.fullmatch("[0-9a-f]{40}", report["commit"]) is not None
        and report["schema"] in SCHEMAS
        and type(report["at_ms"]) is int
        and 0 <= time.time_ns() // 1_000_000 - report["at_ms"] <= 30_000
        and all(type(report[key]) is int and 0 <= report[key] < 2**63 for key in COUNTS)
    )


def drained(report) -> bool:
    return observed(report) and all(report[key] == 0 for key in COUNTS)


def _database_url(url: str) -> str:
    """Preserve the backend's TLS level when passing its URL directly to asyncpg."""
    parsed = urlsplit(url)
    if (parsed.scheme not in {"postgres", "postgresql", "postgresql+asyncpg"}
            or not parsed.hostname or not parsed.path.strip("/") or parsed.fragment):
        raise ValueError("Missing database target")
    params = parse_qsl(parsed.query, keep_blank_values=True, strict_parsing=True)
    tls = [v.lower() for k, v in params if k in ("ssl", "sslmode")]
    if len(tls) > 1 or any(mode not in ("require", "verify-ca", "verify-full", "true", "1") for mode in tls):
        raise ValueError("Ambiguous or insecure database transport")
    query = [(k, v) for k, v in params if k not in ("ssl", "sslmode")]
    if any(k not in ("sslrootcert", "sslcert", "sslkey") for k, _ in query):
        raise ValueError("Unsupported database URL option")
    mode = tls[0] if tls else "require"
    query.append(("sslmode", "verify-full" if mode in ("1", "true") else mode))
    return parsed._replace(scheme="postgresql", query=urlencode(query)).geturl()


def _targets(env):
    commit = env["RENDER_GIT_COMMIT"]
    if not re.fullmatch("[0-9a-f]{40}", commit) or env.get("PROOFSHAPE_BUILD_ID") not in (None, "", commit):
        raise ValueError("Ambiguous release")
    if env.get("ARQ_QUEUE_NAME", QUEUE) != QUEUE:
        raise ValueError("Health and worker queues disagree")
    truthy = ("true", "yes", "on", "1")
    if env.get("DB_REQUIRE_TLS", "1").strip().lower() not in truthy:
        raise ValueError("Insecure database policy")
    redis_url = env["REDIS_URL"]
    redis = urlsplit(redis_url)
    strict = env.get("PRODUCTION_TLS_REQUIRED", "0").strip().lower() in truthy
    if (not redis.hostname or redis.scheme not in ("redis", "rediss") or redis.fragment
            or (strict and redis.scheme != "rediss")):
        raise ValueError("Invalid queue target")
    databases = [v for k, v in parse_qsl(redis.query, keep_blank_values=True) if k == "db"]
    if len(databases) > 1 or (databases and not databases[0].isdecimal()):
        raise ValueError("Ambiguous queue database")
    return commit, _database_url(env["DATABASE_URL"]), redis_url


async def _snapshot(db, queue, commit):
    # ARQ retains claimed and deferred jobs in this sorted set. A score cutoff
    # or a scan of expiring in-progress keys would give a different answer.
    if (await queue.info("replication")).get("role") != "master":
        raise ValueError("Queue is not the primary")
    before = await queue.zcard(QUEUE)
    async with db.transaction(isolation="repeatable_read", readonly=True):
        row = await db.fetchrow(SQL)
    after = await queue.zcard(QUEUE)
    if row is None or set(row.keys()) != {"schema", "at_ms", *PENDING}:
        raise ValueError("Missing database observation")
    return dict(v=1, commit=commit, queue_before=before, queue_after=after, **dict(row))


async def _observe():
    commit, dsn, redis_url = _targets(os.environ)
    import asyncpg
    from arq.connections import RedisSettings, create_pool

    settings = RedisSettings.from_dsn(redis_url)
    settings.conn_retries = 0
    settings.max_connections = 1
    async with await create_pool(settings) as queue:
        if queue.default_queue_name != QUEUE:
            raise ValueError("Unexpected worker queue")
        db = await asyncpg.connect(dsn, timeout=3, command_timeout=4, server_settings=DB_SETTINGS)
        try:
            return await _snapshot(db, queue, commit)
        finally:
            await db.close(timeout=1)


async def _bounded():
    async with asyncio.timeout(10):
        return await _observe()


def main() -> int:
    previous = logging.root.manager.disable
    try:
        # Keep driver warnings, connection details and tracebacks off SSH.
        logging.disable(logging.CRITICAL)
        with open(os.devnull, "w") as sink, redirect_stdout(sink), redirect_stderr(sink):
            report = asyncio.run(_bounded())
        if not observed(report):
            raise ValueError("Invalid observation")
        print(json.dumps(report, separators=(",", ":")))
        return 0
    except Exception:
        print("Release observation unavailable", file=sys.stderr)
        return 2
    finally:
        logging.disable(previous)


if __name__ == "__main__":
    sys.exit(main())
