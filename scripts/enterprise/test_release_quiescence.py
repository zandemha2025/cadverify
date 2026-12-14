"""Offline probe checks. The opt-in hosted case creates its own private services."""

import asyncio
import io
import json
import logging
import os
import sys
import tempfile
import time
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import release_quiescence as q


def quiet():
    return dict(
        v=1, commit="a" * 40, schema="0065_draft_editor",
        at_ms=time.time_ns() // 1_000_000,
        queue_before=0, queue_after=0, jobs=0, batches=0, batch_items=0,
        webhooks=0, uploads=0, deletions=0,
    )


class Gate(unittest.TestCase):
    def test_backend_targets_have_no_implicit_fallback_or_weaker_tls(self):
        env = dict(
            RENDER_GIT_COMMIT="a" * 40, REDIS_URL="rediss://queue.test/2",
            DATABASE_URL="postgresql+asyncpg://db.test/app?ssl=verify-full",
        )
        self.assertEqual(q._targets(env), ("a" * 40, "postgresql://db.test/app?sslmode=verify-full",
                                           "rediss://queue.test/2"))
        self.assertEqual(q._database_url("postgresql://db.test/app"), "postgresql://db.test/app?sslmode=require")
        for key in env:
            incomplete = env.copy()
            del incomplete[key]
            with self.assertRaises(KeyError):
                q._targets(incomplete)
        for change in (
            dict(RENDER_GIT_COMMIT="abc"), dict(PROOFSHAPE_BUILD_ID="b" * 40),
            dict(ARQ_QUEUE_NAME="unused"), dict(ARQ_QUEUE_NAME=""),
            dict(REDIS_URL="redis:///0"), dict(REDIS_URL="redis://queue.test", PRODUCTION_TLS_REQUIRED="1"),
            dict(REDIS_URL="rediss://queue.test?db=1&db=2"),
            dict(DB_REQUIRE_TLS="0"), dict(DATABASE_URL="postgresql://db.test/app?sslmode=disable"),
            dict(DATABASE_URL="postgresql://db.test/app?ssl=require&sslmode=verify-full"),
            dict(DATABASE_URL="postgresql://db.test/app?host=other.test"),
        ):
            with self.subTest(change=change), self.assertRaises(ValueError):
                q._targets({**env, **change})

    def test_fresh_readings_require_zero_in_every_source(self):
        self.assertTrue(q.drained(quiet()))
        self.assertTrue(q.drained(dict(quiet(), schema="0076_release_monitor")))
        for key in ("queue_before", "queue_after", "jobs", "batches", "batch_items",
                    "webhooks", "uploads", "deletions"):
            with self.subTest(key=key):
                busy = {**quiet(), key: 1}
                self.assertTrue(q.observed(busy))
                self.assertFalse(q.drained(busy))
                for value in (-1, 0.0, "0", False, None, 2**63):
                    self.assertFalse(q.observed({**busy, key: value}))

    def test_incomplete_stale_malformed_and_unexpected_evidence(self):
        now = quiet()["at_ms"]
        invalid = [None, [], "{}", {}, dict(quiet(), detail="unexpected")]
        for key in quiet():
            partial = quiet()
            del partial[key]
            invalid.append(partial)
        for change in (dict(schema="0071_workload"), dict(schema=[]), dict(v=True),
                       dict(v=2), dict(commit="A" * 40), dict(commit=None),
                       dict(commit="a" * 7), dict(at_ms=now - 30_001),
                       dict(at_ms=now + 60_000), dict(at_ms=float(now))):
            invalid.append({**quiet(), **change})
        for report in invalid:
            with self.subTest(report=report):
                self.assertFalse(q.observed(report))
                self.assertFalse(q.drained(report))

    def test_cli_only_emits_a_validated_aggregate_even_when_occupied(self):
        report = dict(quiet(), jobs=1)
        out, err = io.StringIO(), io.StringIO()
        with patch.object(q, "_observe", return_value=report), redirect_stdout(out), redirect_stderr(err):
            self.assertEqual(q.main(), 0)
        self.assertEqual(out.getvalue().splitlines(), [out.getvalue().strip()])
        self.assertEqual(json.loads(out.getvalue()), report)
        self.assertEqual(err.getvalue(), "")

    def test_no_driver_details_or_unexpected_data_leak_on_failure(self):
        log = io.StringIO()
        logger = logging.getLogger("probe-fixture")
        handler = logging.StreamHandler(log)
        logger.addHandler(handler)
        self.addCleanup(logger.removeHandler, handler)

        async def failure():
            print("fixture-private")
            print("fixture-private", file=sys.stderr)
            logger.error("fixture-private")
            raise RuntimeError("fixture-private")

        for replacement in (failure, AsyncMock(return_value=dict(quiet(), note="fixture-private"))):
            out, err = io.StringIO(), io.StringIO()
            with patch.object(q, "_observe", replacement), redirect_stdout(out), redirect_stderr(err):
                self.assertEqual(q.main(), 2)
            self.assertEqual(out.getvalue(), "")
            self.assertNotIn("fixture-private", err.getvalue())
            self.assertEqual(log.getvalue(), "")


class Snapshot(unittest.IsolatedAsyncioTestCase):
    async def test_count_redis_on_both_sides_of_the_database_read(self):
        events = []
        record = quiet()
        for key in ("v", "commit", "queue_before", "queue_after"):
            del record[key]

        async def depth(key):
            self.assertEqual(key, "arq:queue")
            events.append("redis")
            return 1 if len(events) == 3 else 0

        async def sql(query):
            events.append("postgres")
            return record

        db = MagicMock()
        db.fetchrow = sql
        queue = AsyncMock()
        queue.info.return_value = {"role": "master"}
        queue.zcard.side_effect = depth
        report = await q._snapshot(db, queue, "a" * 40)
        self.assertEqual(events, ["redis", "postgres", "redis"])
        db.transaction.assert_called_once_with(isolation="repeatable_read", readonly=True)
        self.assertEqual(report["queue_after"], 1)
        self.assertFalse(q.drained(report))

    async def test_replica_or_missing_snapshot_is_not_an_empty_store(self):
        db, queue = MagicMock(), AsyncMock()
        db.fetchrow = AsyncMock(return_value=None)
        queue.zcard.return_value = 0
        for role in ("slave", None, "master"):
            queue.info.return_value = {"role": role}
            with self.assertRaises(ValueError):
                await q._snapshot(db, queue, "a" * 40)
        db.fetchrow.assert_awaited_once()


@unittest.skipUnless(
    os.getenv("GITHUB_ACTIONS") == "true" and os.getenv("RELEASE_QUIESCENCE_INTEGRATION") == "1",
    "Requires the hosted rollback runner and opt-in disposable services",
)
class Hosted(unittest.TestCase):
    def test_private_queue_and_durable_intent_across_upgrade(self):
        import redis
        from release_drill import process, wait
        from tenant_recovery import database_lab

        with tempfile.TemporaryDirectory() as output, database_lab(Path(output)) as (root, env, command):
            socket = str(root / "arq.sock")
            server = ["redis-server", "--port", "0", "--unixsocket", socket, "--unixsocketperm", "700",
                      "--dir", str(root), "--save", "", "--appendonly", "no"]
            # Substitute only the addresses. Both stores are reachable via private Unix sockets only.
            targets = ("a" * 40, f"postgresql://drill@/pilot?host={root}&sslmode=disable", f"unix://{socket}")

            def sql(statement):
                command("psql", "-X", "-v", "ON_ERROR_STOP=1", "-h", str(root),
                        "-U", "drill", "-d", "pilot", "-c", statement)

            def inspect():
                with patch.dict(os.environ, env, clear=True), patch.object(q, "_targets", return_value=targets):
                    report = asyncio.run(q._bounded())
                self.assertTrue(q.observed(report))
                return report

            with process(server, root, env) as proc, redis.Redis(unix_socket_path=socket) as queue:
                wait(lambda: queue.info("server")["process_id"] == proc.pid, "Missing private queue", 5)
                command(sys.executable, "-m", "alembic", "upgrade", "0065_draft_editor")
                initial = inspect()
                self.assertEqual(initial["schema"], "0065_draft_editor")
                self.assertTrue(q.drained(initial))

                # A deferred job has a future score. No worker is running in this lab.
                queue.zadd("arq:queue", {"future": time.time_ns() // 1_000_000 + 60_000})
                delayed = inspect()
                self.assertEqual((delayed["queue_before"], delayed["queue_after"]), (1, 1))
                self.assertFalse(q.drained(delayed))
                self.assertEqual(queue.zrem("arq:queue", "future"), 1)

                sql("""
                    INSERT INTO organizations(id, name, slug) VALUES ('org', 'Synthetic', 'synthetic');
                    INSERT INTO users(id, email, email_lower, role, auth_provider, current_org_id, plan, full_name)
                        VALUES (1, 'test@example.test', 'test@example.test', 'analyst', 'password', 'org', 'pilot', 'Test');
                    INSERT INTO jobs(ulid, user_id, org_id, job_type, status)
                        VALUES ('job', 1, 'org', 'stored_check', 'queued');
                    INSERT INTO batches(id, ulid, user_id, org_id, input_mode, status)
                        VALUES (1, 'batch', 1, 'org', 'zip', 'extracting');
                    INSERT INTO batch_items(ulid, batch_id, org_id, filename, status)
                        VALUES ('item', 1, 'org', 'part', 'processing');
                    INSERT INTO webhook_deliveries(batch_id, org_id, event_type, payload_json)
                        VALUES (1, 'org', 'batch.completed', '{}');
                    INSERT INTO direct_uploads(ulid, org_id, user_id, purpose, status, filename, content_type,
                        expected_size_bytes, part_size_bytes, part_count, object_key, multipart_upload_id,
                        idempotency_key_hash, request_fingerprint, expected_checksum_sha256, expires_at)
                        VALUES ('upload', 'org', 1, 'batch_zip', 'failed', 'part', 'application/zip', 1,
                            5242880, 1, 'object', 'multipart', repeat('a',64), repeat('b',64), repeat('c',64), now());
                    INSERT INTO data_deletions(ulid, scope, org_id, target, status, final_sweep_due_at)
                        VALUES ('deletion', 'organization', 'org', 'org', 'done', now() + interval '15 minutes');
                """)
                busy = inspect()
                self.assertEqual([busy[key] for key in q.PENDING], [1] * 6)
                self.assertFalse(q.drained(busy))
                command(sys.executable, "-m", "alembic", "upgrade", "0076_release_monitor")
                upgraded = inspect()
                self.assertEqual(upgraded["schema"], "0076_release_monitor")
                self.assertEqual([upgraded[key] for key in q.PENDING], [1] * 6)
                sql("""
                    UPDATE jobs SET status='partial';
                    UPDATE batches SET status='cancelled';
                    UPDATE batch_items SET status='skipped';
                    UPDATE webhook_deliveries SET status='delivered';
                    UPDATE direct_uploads SET storage_cleaned_at=now();
                    UPDATE data_deletions SET final_sweep_due_at=NULL, completed_at=now();
                """)
                self.assertTrue(q.drained(inspect()))
