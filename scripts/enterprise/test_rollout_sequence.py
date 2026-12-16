"""Offline interlocks for partial releases and changes during the last observation."""

from contextlib import redirect_stdout
from dataclasses import replace
from io import StringIO
import unittest
from unittest.mock import patch

import release_quiescence
import release_render as release
from release_identity import PRIOR_SCHEMA
from test_release_render import Host, NEW, OLD

ORDER = ["api", "worker", "web"]


class SequenceTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(redirect_stdout(StringIO()))
        for call in ("run", "request"):
            self.enterContext(patch.object(release, call, side_effect=AssertionError("Unexpected provider I/O")))

    def test_changed_deployment_during_workload_read_blocks_the_next_write_or_success(self):
        for boundary, changed in enumerate([*ORDER, "api"]):
            with self.subTest(boundary=boundary, changed=changed):
                host = Host()
                read = host.workload

                def race():
                    observation = read()
                    if len(host.started) == boundary:
                        # Even a restart at the same SHA invalidates the observed process.
                        host.live[changed] = replace(host.live[changed], deploy="dep-concurrent")
                    return observation

                host.workload = race
                with self.assertRaises(release.Hold):
                    release.reconcile(host, NEW)
                self.assertEqual(host.started, ORDER[:boundary])

    def test_public_read_must_not_overwrite_or_accept_a_changed_anchor(self):
        for boundary in (0, 1):
            with self.subTest(boundary=boundary):
                host = Host()
                host.locked = False
                read = host.public

                def race(web, api):
                    read(web, api)
                    if len(host.started) == boundary:
                        host.live["web"] = replace(host.live["web"], deploy="dep-concurrent")

                host.public = race
                with self.assertRaises(release.Hold):
                    release.reconcile(host, NEW, web_only=True)
                self.assertEqual(host.started, ["web"][:boundary])

    def test_workload_can_expire_while_rechecking_the_provider(self):
        host = Host()
        snapshot = host.snapshot
        read = host.workload
        now_ms = 1_900_000_000_000
        sampled = False

        def observe():
            nonlocal sampled
            sampled = True
            return {**read(), "at_ms": now_ms}

        def delayed_snapshot(*, locked):
            nonlocal now_ms
            if sampled:
                now_ms += 30_001
            return snapshot(locked=locked)

        host.workload = observe
        host.snapshot = delayed_snapshot
        with patch.object(release_quiescence.time, "time_ns", side_effect=lambda: now_ms * 1_000_000):
            with self.assertRaises(release.Hold):
                release.reconcile(host, NEW)
        self.assertEqual(host.started, [])

    def test_every_pending_source_holds_at_every_boundary_and_resumes_without_replaying(self):
        for boundary in range(len(ORDER) + 1):
            for counter in release_quiescence.COUNTS:
                with self.subTest(boundary=boundary, counter=counter):
                    host = Host()
                    read = host.workload

                    def busy():
                        return {**read(), counter: int(len(host.started) == boundary)}

                    with patch.object(host, "workload", busy), self.assertRaises(release.Hold):
                        release.reconcile(host, NEW)
                    self.assertEqual(host.started, ORDER[:boundary])
                    host.started.clear()
                    confirmed = release.reconcile(host, NEW)
                    self.assertEqual(host.started, ORDER[boundary:])
                    self.assertEqual(confirmed, host.live)
                    self.assertTrue(all(record.sha == NEW for record in confirmed.values()))

    def test_partial_resume_requires_independent_migration_and_worker_evidence(self):
        host = Host()
        host.start("api", NEW)
        host.started.clear()
        current = host.workload()
        for stale in (dict(schema=PRIOR_SCHEMA), dict(commit=OLD)):
            with self.subTest(stale=stale), patch.object(host, "workload", return_value={**current, **stale}):
                with self.assertRaises(release.Hold):
                    release.reconcile(host, NEW)
                self.assertEqual(host.started, [])

        host.start("worker", NEW)
        host.started.clear()
        host.worker = OLD
        with self.assertRaises(release.Hold):
            release.reconcile(host, NEW)
        self.assertEqual(host.started, [])
        host.worker = NEW
        release.reconcile(host, NEW)
        self.assertEqual(host.started, ["web"])
