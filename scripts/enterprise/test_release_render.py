"""Exercise rollout decisions with a fake control plane. All I/O is replaced."""

from dataclasses import replace
import json
import sys
from contextlib import redirect_stdout, redirect_stderr
from io import StringIO
import time
import unittest
from unittest.mock import patch

import release_render as release
from release_identity import PRIOR_SCHEMA, WORKER_SCHEMA

OLD, NEW, STALE = release.PRIOR, "b" * 40, "c" * 40


class Host:
    def __init__(self):
        self.live = {key: release.Anchor(f"dep-{key}old", OLD) for key in release.SERVICES}
        self.started = []
        self.schema = PRIOR_SCHEMA
        self.worker = self.web = OLD
        self.locked = self.compatible = True
        self.queue = 0
        self.backlog = 0
        self.blocked = True
        self.after = lambda key: None

    def snapshot(self, *, locked):
        if self.locked != locked:
            raise release.Hold("unexpected maintenance state")
        return self.live.copy()

    def api(self):
        return {
            "status": "ok", "version": self.live["api"].sha,
            "checks": {
                "postgres": {"ok": True, "schema_revision": self.schema},
                "redis": {"ok": True},
                "worker": {"state": "ok", "build_id": self.worker,
                           "heartbeat_age_seconds": 15, "stale_threshold_seconds": 90},
                "queue": {"name": "arq:queue", "depth": self.queue},
                "object_store": {"expected": True, "ok": True},
            },
        }

    def web_build(self):
        return self.web

    def start(self, key, sha):
        self.started.append(key)
        self.live[key] = anchor = release.Anchor(f"dep-{key}new", sha)
        if key == "api":
            self.schema = WORKER_SCHEMA
        if key == "worker":
            self.worker = sha
        if key == "web":
            self.web = sha
        self.after(key)
        return anchor

    def workload(self):
        return {"v": 1, "commit": self.live["api"].sha, "schema": self.schema, "at_ms": int(time.time() * 1000),
                "queue_before": 0, "queue_after": 0, "jobs": self.backlog, "batches": 0, "batch_items": 0,
                "webhooks": 0, "uploads": 0, "deletions": 0}

    def maintenance(self):
        if not self.blocked:
            raise release.Hold("public bypass")

    def check_source(self, live, sha, *, web_only):
        if not self.compatible:
            raise release.Hold("unreviewed migration or changed backend")

    def public(self, web, api):
        if self.web != web or self.live["api"].sha != api:
            raise release.Hold("public mismatch")


class TestRender(unittest.TestCase):
    def setUp(self):
        self.host = Host()

    def run_plan(self, **options):
        return release.reconcile(self.host, NEW, **options)

    def test_require_exactly_one_live_deployment_and_no_transitions(self):
        row = {"id": "dep-ab123", "status": "live", "commit": {"id": NEW}}
        self.assertEqual(release.current([row]), release.Anchor(row["id"], NEW))
        for records in ([], None, {}, "unavailable", [None], [row, row], [dict(row, id="")],
                        [dict(row, commit=None)], [dict(row, commit={"id": NEW[:12]})],
                        [dict(row, commit={"id": "z" * 40})]):
            with self.subTest(records=records), self.assertRaises(release.Hold):
                release.current(records)
        for state in ("created", "queued", "build_in_progress", "pre_deploy_in_progress",
                      "update_in_progress", "unknown"):
            with self.subTest(state=state), self.assertRaises(release.Hold):
                release.current([row, dict(row, id="dep-b", status=state)])

    def test_api_proves_schema_before_worker_then_web_and_repeat_is_read_only(self):
        self.run_plan()
        self.assertEqual(self.host.started, ["api", "worker", "web"])
        self.host.started.clear()
        self.run_plan()
        self.assertEqual(self.host.started, [])
        self.host.locked = False
        self.run_plan(verify_only=True)
        self.assertEqual(self.host.started, [])

    def test_verification_cannot_repair_a_stale_release(self):
        self.host.locked = False
        with self.assertRaises(release.Hold):
            self.run_plan(verify_only=True)
        self.assertEqual(self.host.started, [])

    def test_fail_closed_before_writing(self):
        for field, value in (("locked", False), ("compatible", False), ("queue", 1), ("queue", None),
                             ("backlog", 1), ("blocked", False)):
            self.host = Host()
            setattr(self.host, field, value)
            with self.subTest(field=field), self.assertRaises(release.Hold):
                self.run_plan()
            self.assertEqual(self.host.started, [])

    def test_incomplete_migration_or_lost_isolation_blocks_worker(self):
        for field, value in (("schema", None), ("schema", "0071_workload"), ("locked", False),
                             ("backlog", 1), ("blocked", False)):
            self.host = Host()
            self.host.after = lambda key: setattr(self.host, field, value)
            with self.subTest(field=field), self.assertRaises(release.Hold):
                self.run_plan()
            self.assertEqual(self.host.started, ["api"])

    def test_predeploy_race_blocks_next_write(self):
        def change_web(key):
            if key == "api":
                self.host.live["web"] = replace(self.host.live["web"], deploy="dep-race")
        self.host.after = change_web
        with self.assertRaises(release.Hold):
            self.run_plan()
        self.assertEqual(self.host.started, ["api"])

    def test_stale_worker_and_stale_web_fail_even_if_healthy(self):
        for key in ("worker", "web"):
            self.host = Host()
            self.host.after = lambda service: setattr(self.host, key, STALE) if service == key else None
            with self.subTest(key=key), self.assertRaises(release.Hold):
                self.run_plan()
            self.assertEqual(self.host.started[-1], key)

    def test_internally_inconsistent_worker_metadata_never_qualifies(self):
        self.run_plan()
        self.host.locked = False
        for name, value in (("state", "stale"), ("build_id", None), ("heartbeat_age_seconds", 99),
                            ("heartbeat_age_seconds", False), ("heartbeat_age_seconds", -5),
                            ("heartbeat_age_seconds", None), ("stale_threshold_seconds", 0)):
            data = self.host.api()
            data["checks"]["worker"][name] = value
            with self.subTest(name=name), patch.object(self.host, "api", return_value=data), self.assertRaises(release.Hold):
                self.run_plan(verify_only=True)

    def test_web_only_preserves_live_api_and_worker_and_checks_real_http(self):
        self.host.locked = False
        self.host.api = lambda: self.fail("a web-only change must not require private API access")
        self.run_plan(web_only=True)
        self.run_plan(web_only=True, verify_only=True)
        self.assertEqual(self.host.started, ["web"])
        self.assertEqual((self.host.live["api"].sha, self.host.live["worker"].sha), (OLD, OLD))
        self.host.web = OLD
        with self.assertRaises(release.Hold):
            self.run_plan(web_only=True, verify_only=True)

    def test_web_only_refuses_backend_changes_or_existing_worker_drift(self):
        self.host.locked = False
        self.host.compatible = False
        with self.assertRaises(release.Hold):
            self.run_plan(web_only=True)
        self.host.compatible = True
        self.host.live["worker"] = replace(self.host.live["worker"], sha=STALE)
        with self.assertRaises(release.Hold):
            self.run_plan(web_only=True)
        self.assertEqual(self.host.started, [])

    def test_legacy_missing_identity_is_allowed_only_for_the_pinned_worker(self):
        data = self.host.api()
        del data["checks"]["worker"]["build_id"]
        del data["checks"]["postgres"]["schema_revision"]
        release.check_api(data, OLD, OLD, isolated=True)
        with self.assertRaises(release.Hold):
            release.check_api(data, OLD, NEW, isolated=True)
        for name in ["jobs", "queue", "", None]:
            data["checks"]["queue"]["name"] = name
            with self.assertRaises(release.Hold):
                release.check_api(data, OLD, OLD, isolated=True)

    def test_must_measure_this_database_and_this_build(self):
        report = self.host.workload()
        for mismatch in (dict(commit=STALE), dict(schema=WORKER_SCHEMA), dict(at_ms=0)):
            with patch.object(self.host, "workload", return_value={**report, **mismatch}), self.assertRaises(release.Hold):
                self.run_plan()
            self.assertEqual(self.host.started, [])

    def test_recheck_after_worker_even_on_resume(self):
        self.host.after = lambda key: setattr(self.host, "backlog", 1) if key == "worker" else None
        with self.assertRaises(release.Hold):
            self.run_plan()
        self.assertEqual(self.host.started, ["api", "worker"])
        self.host.started.clear()
        self.host.backlog = 0
        self.run_plan()
        self.assertEqual(self.host.started, ["web"])


def inventory(locked=True):
    return [{"service": {
        "id": identifier, "type": "background_worker" if key == "worker" else "web_service",
        "name": "cadverify-" + key, "autoDeploy": "no", "ownerId": "team-fixture",
        "repo": release.REPOSITORY, "branch": "main", "suspended": "not_suspended",
        "serviceDetails": {"region": "oregon", "numInstances": 1, "maintenanceMode": {"enabled": locked}},
    }} for key, identifier in release.SERVICES.items()]


class RenderAdapterTests(unittest.TestCase):
    def setUp(self):
        self.provider = release.Render()

    def test_expected_provider_shape_and_explicit_locked_ingress(self):
        deploy = {"status": "live", "id": "dep-abc12", "commit": {"id": NEW}}
        listing = [json.dumps([dict(deploy, id="dep-" + name, serviceId=identifier)])
                   for name, identifier in release.SERVICES.items()]
        with patch.object(release, "run", side_effect=[json.dumps(inventory()), *listing]):
            observed = self.provider.snapshot(locked=True)
        for stale in ([listing[0]] * 3, [json.dumps([deploy])] * 3, listing[::-1]):
            with patch.object(release, "run", side_effect=[json.dumps(inventory()), *stale]), self.assertRaises(release.Hold):
                self.provider.snapshot(locked=True)
        self.assertEqual([i.sha for i in observed.values()], [NEW] * 3)
        for ev in ([], inventory(False), inventory()[:-1], inventory() * 2):
            with self.assertRaises(release.Hold):
                release.inventory(ev, True)
        for name, value in (
            ("id", "srv-other"), ("name", "staging"), ("type", "static_site"), ("autoDeploy", "yes"),
            ("ownerId", "wrong"), ("repo", "https://example.invalid"), ("branch", "dev"),
            ("suspended", "suspended"), ("numInstances", True), ("numInstances", 2),
            ("autoscaling", {"enabled": True}), ("maintenanceMode", {"enabled": 1}), ("region", "elsewhere"),
        ):
            rows = inventory()
            api = rows[0]["service"]
            (api if name in api else api["serviceDetails"])[name] = value
            with self.subTest(name=name), self.assertRaises(release.Hold):
                release.inventory(rows, True)

    def test_start_pins_the_selected_commit_and_expects_one_live_receipt(self):
        deploy = {"status": "live", "id": "dep-abc12", "commit": {"id": NEW}}
        with patch.object(release, "run", return_value=json.dumps(deploy)) as run:
            self.assertEqual(self.provider.start("worker", NEW), release.Anchor("dep-abc12", NEW))
        run.assert_called_once_with("render", "deploys", "create", release.SERVICES["worker"],
                                    "--commit", NEW, "--wait", "--confirm", "--output", "json", timeout=3600)
        with patch.object(release, "run", return_value=json.dumps(dict(deploy, serviceId=release.SERVICES["api"]))):
            with self.assertRaises(release.Hold):
                self.provider.start("worker", NEW)
        with patch.object(release, "run", return_value=json.dumps(dict(deploy, status="created"))):
            with self.assertRaises(release.Hold):
                self.provider.start("worker", NEW)

    def test_source_checks_cover_every_running_service_and_migrations(self):
        before = Host().live
        with patch.object(release, "run", return_value="future") as run, self.assertRaises(release.Hold):
            self.provider.check_source(before, NEW, web_only=False)
        self.assertEqual(run.call_count, 4)
        with patch.object(release, "run") as run:
            self.provider.check_source(before, NEW, web_only=True)
        run.assert_called_with("git", "diff", "--quiet", OLD, NEW, "--", "backend", ":(exclude)backend/tests/**")

    def test_commit_selection_is_literal_and_requires_main_ancestry(self):
        with patch.object(release, "run", return_value=NEW) as run:
            self.assertEqual(release.target_revision(NEW[:12]), NEW)
            run.assert_called_with("git", "merge-base", "--is-ancestor", NEW, "origin/main")
            for unsafe in ["", "-a", "HEAD", "main", "deadbeef^", "01234a", "A" * 40]:
                with self.subTest(unsafe=unsafe), self.assertRaises(release.Hold):
                    release.target_revision(unsafe)

    def test_both_public_hosts_must_be_closed(self):
        with patch.object(release, "request") as request:
            self.provider.maintenance()
        self.assertEqual(request.call_count, 2)
        request.assert_any_call(release.WEB, "/login", status=503)
        request.assert_any_call(release.API, "/health", status=503)

    def test_public_identity_is_more_than_status_ok(self):
        body = {"version": NEW, "build_id": NEW, "status": "ok", "postgres": True, "redis": True, "async": {"worker": "ok"}}
        for web, delta in ((NEW, {}), (OLD, {}), (NEW, {"version": OLD}), (NEW, {"build_id": OLD}),
                           (NEW, {"async": {"worker": "unknown"}}), (NEW, {"redis": 1}), (NEW, {"postgres": False})):
            with patch.object(release, "request", side_effect=[(web, ""), (None, json.dumps({**body, **delta}))]):
                if delta or web != NEW:
                    with self.assertRaises(release.Hold):
                        self.provider.public(NEW, NEW)
                else:
                    self.provider.public(NEW, NEW)

    def test_garbled_provider_does_not_echo_private_output(self):
        for invalid in ("not-json", "{}", '[{"service":{"private":"sensitive-fixture"}}]'):
            out = StringIO()
            with patch.object(sys, "argv", ["check", "--verify-only"]), patch.object(release, "target_revision", return_value=NEW), \
                    patch.object(release, "run", return_value=invalid), redirect_stdout(out), redirect_stderr(out):
                self.assertEqual(release.main(), 1)
            self.assertIn("HOLD", out.getvalue())
            self.assertNotIn("sensitive-fixture", out.getvalue())
