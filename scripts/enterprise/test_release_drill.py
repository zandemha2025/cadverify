"""Small offline controls for the release rehearsal. No services, network or project builds."""

import asyncio
import json
import os
import sys
import tarfile
import tempfile
import unittest
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import httpx
import operations_report
import release_shares
from operations_drill import PHASES, release_checks
from release_drill import prior_migration_refusal, proxy_result, startup_sweep, verify, verify_sweeps, wait_until_empty, web_environment
from release_identity import (
    INTERMEDIATE_SCHEMA,
    PRIOR,
    PRIOR_SCHEMA,
    PRIOR_WEB,
    WORKER_SCHEMA,
    release_probe,
    web_receipt,
    worker_allowed,
    worker_receipt,
    worker_sources,
)
from release_policy import REQUIRED, ROLES, digest, release_ready, window

SHA = "b" * 40
HEAD = "0076_release_monitor"


def example(prior_web=PRIOR_WEB):
    start = datetime(2025, 12, 1, tzinfo=UTC)
    sample = {
        "minute": start.isoformat(),
        "admitted": False,
        "duration_ms": 200,
        "queue_ms": 100,
        "file_class": "STL",
        "outcome": "completed",
    }
    data = {
        "kind": "simulation",
        "decision": "hold",
        "completed": True,
        "at": start.isoformat(),
        "dependencies": [["synthetic", "1"]],
        "pending_reviewers": list(ROLES),
        "exceptions": ["no external proof"],
        "missing_external_evidence": list(REQUIRED),
        "observations": {},
        "legacy_shares": {
            phase: {
                "rows_sha256": "d" * 64,
                "hold": phase in ("held", "rollback", "recovered"),
                "http": [404 if denied else 200, 200],
                "body_sha256": [None if denied else "e" * 64, "f" * 64],
            }
            for phase, denied in (("prior", False), ("aligned", False), ("held", True),
                                  ("rollback", False), ("recovered", True))
        },
        "rollback_startup": {
            "exit_code": 255,
            "refused_revision": HEAD,
            "schema_after": HEAD,
            "depth": 0,
            "observed_at": (start + timedelta(seconds=1)).isoformat(),
        },
        "bridge": {"schema": INTERMEDIATE_SCHEMA, "candidate_allowed": False},
        "sweeps": {
            "startup": {"checked": 1, "alerted": 0, "failed": 0},
            "direct": {"checked": 0, "alerted": 0, "failed": 0},
            "advanced_once": True,
        },
        "diagnostic": sample,
        "illustrative_window": window([sample], start + timedelta(minutes=1), 60000),
    }
    for key, commit, schema, sign in [("prior", PRIOR, PRIOR_SCHEMA, "a"), ("candidate", SHA, HEAD, "b")]:
        web_commit = prior_web if key == "prior" else commit
        data[key] = {
            "release": commit,
            "web_release": web_commit,
            "schema": schema,
            "requirements_lock": "a" * 64,
            "image_digests": None,
            "signed_build_provenance": None,
            "frontend_lock": sign * 64,
            "worker_source_sha256": sign * 64,
            "web_build_sha256": sign * 64,
            "web_source_tree": sign * 40,
            "web_probe": {"release": web_commit, "http": 200, "scripts": 1, "scripts_sha256": sign * 64},
        }
    for i, (phase, (web, api, worker, schema)) in enumerate(PHASES.items()):
        probe = None
        status = 200 if worker else 503
        if worker:
            probe = {
                "release": data[worker]["release"],
                "source_sha256": data[worker]["worker_source_sha256"],
                "challenge_sha256": f"{i:064x}",
                "process_matched": True,
            }
        data["observations"][phase] = {
            "web": data[web]["web_release"],
            "api": data[api]["release"],
            "worker": probe["release"] if probe else None,
            "reported_schema": HEAD if api == "candidate" else None,
            "heartbeat_release": SHA if api == worker == "candidate" else None,
            "schema": data[schema]["schema"],
            "observed_at": (start + timedelta(seconds={"rollback": 3, "recovered": 5}.get(phase, 0))).isoformat(),
            "web_started_at": (start + timedelta(seconds={"rollback": 2, "recovered": 4}.get(phase, 0))).isoformat(),
            "depth": int(phase == "backlog"),
            "web_probe": deepcopy(data[web]["web_probe"]),
            "worker_probe": probe,
            "healthy": bool(worker),
            "state": "ok" if worker else "unknown",
            "health_http": status,
            "deep_http": status,
            "admitted": phase
            in {"prior", "aligned", "drained", "recovered"},
        }
    for i, key in enumerate(
        ("prior_result", "compatible_result", "expanded_write", "candidate_result", "rollback_write")
    ):
        data[key] = {"analysis_id": i + 1, "persisted_rows": 1, "csv_sha256": f"{i:064x}"}
    data["expanded_read"] = dict(data["prior_result"])
    data["rollback_result"] = dict(data["candidate_result"])
    data["proxy"] = {
        key: {"anonymous_http": 401, "session_http": 200, "csv_sha256": data[key + "_result"]["csv_sha256"]}
        for key in ("prior", "candidate", "rollback")
    }
    return data


class ReleaseReviewTests(unittest.TestCase):
    def test_legacy_hold_survives_restart_but_old_api_is_diagnostic_only(self):
        data = example()
        self.assertEqual(release_checks(data, SHA), [])
        data["observations"]["rollback"]["admitted"] = True
        self.assertIn("traffic:rollback", release_checks(data, SHA))
        for phase, key, value in (
            ("prior", "http", [404, 200]),
            ("aligned", "body_sha256", ["e" * 64, "e" * 64]),
            ("held", "hold", 1),
            ("held", "body_sha256", ["e" * 64, "f" * 64]),
            ("held", "rows_sha256", "c" * 64),
            ("rollback", "http", [404, 200]),
            ("rollback", "hold", False),
            ("recovered", "http", [200, 200]),
            ("recovered", "http", [404, 404]),
            ("recovered", "body_sha256", [None, "c" * 64]),
        ):
            with self.subTest(phase=phase, key=key, value=value):
                data = example()
                data["legacy_shares"][phase][key] = value
                self.assertIn("legacy_shares", release_checks(data, SHA))
        data = example()
        del data["legacy_shares"]
        self.assertIn("legacy_shares", release_checks(data, SHA))

    def test_unified_prior_pin_still_requires_precise_web_identity(self):
        with patch("release_identity.PRIOR_WEB", PRIOR):
            self.assertEqual(release_checks(example(PRIOR), SHA), [])
            self.assertIn("build_evidence", release_checks(example("e" * 40), SHA))

    def test_anonymous_issuer_probe_rejects_leaks_and_distinguishes_the_sibling(self):
        paths = ["/s/cost/one", "/s/cost/two"]
        denial = {"code": "NOT_FOUND", "message": "Shared record not found",
                  "doc_url": "http://localhost:3000/docs#NOT_FOUND"}
        sibling = {"kind": "part", "filename": "part-3.step", "quantity": 3}

        def sql(statement):
            return release_shares.ISSUERS[0] if "tenant_policies" in statement else "synthetic rows"

        def reply(request):
            self.assertNotIn("cookie", request.headers)
            if request.url.path == paths[0]:
                return httpx.Response(404, json=denial, headers={"Set-Cookie": "unexpected=1"})
            return httpx.Response(200, json=sibling)

        with httpx.Client(base_url="http://test", transport=httpx.MockTransport(reply),
                          cookies={"unexpected": "1"}) as client:
            data = release_shares.probe(client, paths, sql)
            self.assertEqual(data["http"], [404, 200])
            self.assertIs(data["hold"], True)
            self.assertIsNone(data["body_sha256"][0])
            self.assertNotIn("part-3", json.dumps(data))
            self.assertNotIn("/s/cost/", json.dumps(data))
            for response, changes in ((denial, {"note": "private"}), (sibling, {"cost": 12}),
                                      (sibling, {"filename": "part-2.step"})):
                with patch.dict(response, changes), self.assertRaises(RuntimeError):
                    release_shares.probe(client, paths, sql)

    def test_only_the_pinned_web_can_run_with_the_prior_backend_in_the_drill(self):
        web = "d" * 40
        with patch("release_identity.PRIOR_WEB", web):
            data = example(web)
            self.assertEqual(release_checks(data, SHA), [])
            self.assertFalse(release_ready(data["observations"]["prior"], PRIOR, PRIOR_SCHEMA))
            self.assertTrue(release_checks(example(PRIOR), SHA))
            self.assertTrue(release_checks(example("e" * 40), SHA))
            data["observations"]["stale_web"]["admitted"] = True
            self.assertIn("traffic:stale_web", release_checks(data, SHA))

    def test_receipt_cannot_nominate_its_own_web_build(self):
        for key in ("prior", "candidate"):
            data = example()
            data[key]["web_release"] = "d" * 40
            self.assertIn("build_evidence", release_checks(data, SHA))
        data = example()
        data["candidate"]["web_build_sha256"] = data["prior"]["web_build_sha256"]
        self.assertIn("build_evidence", release_checks(data, SHA))

    def test_old_migrator_must_refuse_before_a_cold_restart_with_empty_queue(self):
        data = example()
        del data["rollback_startup"]
        self.assertIn("rollback_startup", release_checks(data, SHA))
        for key, value in (("exit_code", 0), ("refused_revision", PRIOR_SCHEMA),
                           ("schema_after", PRIOR_SCHEMA), ("depth", 1), ("observed_at", data["at"])):
            with self.subTest(key=key):
                data = example()
                data["rollback_startup"][key] = value
                self.assertIn("rollback_startup", release_checks(data, SHA))
        data = example()
        data["observations"]["rollback"]["web_started_at"] = data["at"]
        self.assertIn("rollback_startup", release_checks(data, SHA))
        for phase in ("rollback", "recovered"):
            with self.subTest(phase=phase):
                data = example()
                data["observations"][phase]["depth"] = 1
                self.assertIn("queue", release_checks(data, SHA))
        data = example()
        data["observations"]["recovered"]["web_started_at"] = data["observations"]["rollback"]["observed_at"]
        self.assertIn("rollback_startup", release_checks(data, SHA))
        del data["observations"]["recovered"]["web_started_at"]
        self.assertIn("rollback_startup", release_checks(data, SHA))

    def test_each_web_session_download_must_match_the_persisted_batch(self):
        for phase in ("prior", "candidate", "rollback"):
            for key, value in (("anonymous_http", 200), ("session_http", 503), ("csv_sha256", "f" * 64)):
                with self.subTest(phase=phase, field=key):
                    data = example()
                    data["proxy"][phase][key] = value
                    self.assertIn("proxy:" + phase, release_checks(data, SHA))
        data = example()
        del data["proxy"]
        self.assertIn("proxy:rollback", release_checks(data, SHA))

    def test_report_describes_the_isolated_rollback_only_after_a_proven_restart(self):
        sample = example()
        summary = operations_report.rollback_summary(sample)
        self.assertIn("uvicorn", summary)
        self.assertIn("incident hold", summary)
        self.assertIn("kept traffic closed", summary)
        for key in ("rollback_startup", "observations", "proxy", "rollback_result", "legacy_shares"):
            data = deepcopy(sample)
            del data[key]
            self.assertNotIn("uvicorn", operations_report.rollback_summary(data))
        sample["observations"]["rollback"]["admitted"] = True
        self.assertNotIn("uvicorn", operations_report.rollback_summary(sample))

    def test_replay_rejects_a_different_revision_or_ambiguous_receipt(self):
        with tempfile.TemporaryDirectory() as root, patch("release_drill.git", return_value="c" * 40):
            output = Path(root)
            (output / "release-test.json").write_text(json.dumps(example()))
            with self.assertRaisesRegex(RuntimeError, "scope_or_outstanding_approval"):
                verify(output, "c" * 40)
            (output / "release-second.json").write_text("{}")
            with self.assertRaisesRegex(RuntimeError, "single release receipt"):
                verify(output, SHA)

    def test_nominal_and_unobserved(self):
        data = example()
        self.assertEqual(release_checks(data, SHA), [])
        for phase in data["observations"].values():
            del phase["web_probe"]
            del phase["worker_probe"]
        issues = release_checks(data, SHA)
        self.assertIn("web_identity:aligned", issues)
        self.assertIn("worker_identity:aligned", issues)

    def test_handoff_waits_for_a_second_quiet_period_after_new_work(self):
        depths = iter([0, 0, 5, 1, 0, 0, 0, 0])
        queue = SimpleNamespace(zcard=lambda _: next(depths))

        def until_empty(probe, issue):
            self.assertEqual([probe() for _ in range(8)], [False] * 7 + [True])

        with (patch("release_drill.wait", side_effect=until_empty),
              patch("release_drill.time.monotonic", side_effect=[0, .35, .4, .7, 1, 1.1, 1.2, 1.6])):
            wait_until_empty(queue, "outage")

        with patch("release_drill.wait", side_effect=RuntimeError("timeout")):
            with self.assertRaisesRegex(RuntimeError, "did not drain before outage"):
                wait_until_empty(queue, "outage")

    def test_outage_starts_empty_and_cannot_take_credit_for_queued_startup_tasks(self):
        data = example()
        # A stopped worker left five startup jobs behind, then one upload.
        data["observations"]["stopped"]["depth"] = 5
        data["observations"]["backlog"]["depth"] = 6
        self.assertIn("queue", release_checks(data, SHA))

    def test_altered_phases_are_rejected(self):
        original = example()
        for phase, field, replacement, problem in (
            ("prior_bridge", "admitted", True, "traffic"),
            ("prior_expanded", "admitted", True, "traffic"),
            ("rollback", "heartbeat_release", SHA, "health_identity"),
            ("recovered", "heartbeat_release", PRIOR, "health_identity"),
            ("stale_worker", "admitted", True, "traffic"),
            ("stale_web", "admitted", True, "traffic"),
            ("aligned", "web_probe", original["prior"]["web_probe"], "web_identity"),
            ("aligned", "worker_probe", original["observations"]["prior"]["worker_probe"], "worker_identity"),
            ("prior_expanded", "schema", PRIOR_SCHEMA, "traffic"),
            ("new_worker_prior_api", "schema", INTERMEDIATE_SCHEMA, "traffic"),
            ("stale_worker", "reported_schema", INTERMEDIATE_SCHEMA, "health_identity"),
            ("stale_worker", "heartbeat_release", SHA, "health_identity"),
            ("aligned", "heartbeat_release", None, "health_identity"),
            ("drained", "heartbeat_release", PRIOR, "health_identity"),
            (
                "drained",
                "worker_probe",
                original["observations"]["aligned"]["worker_probe"],
                "worker_identity",
            ),
            (
                "backlog",
                "worker_probe",
                original["observations"]["aligned"]["worker_probe"],
                "worker_identity",
            ),
        ):
            with self.subTest(phase=phase, field=field):
                data = deepcopy(original)
                data["observations"][phase][field] = replacement
                self.assertIn(problem + ":" + phase, release_checks(data, SHA))

    def test_only_full_release_schema_allows_candidate_startup(self):
        self.assertTrue(worker_allowed(HEAD))
        self.assertEqual(WORKER_SCHEMA, HEAD)
        for schema in (None, PRIOR_SCHEMA, "0071_workload", "unrecognized"):
            self.assertFalse(worker_allowed(schema))
            data = example()
            data["candidate"]["schema"] = schema
            self.assertIn("scope_or_outstanding_approval", release_checks(data, SHA))
        data = example()
        data["bridge"]["candidate_allowed"] = True
        self.assertIn("scope_or_outstanding_approval", release_checks(data, SHA))

    def test_health_cannot_substitute_for_executed_sweeps(self):
        data = example()
        del data["sweeps"]
        self.assertIn("release_sweep", release_checks(data, SHA))
        for job, field, value in [
            ("startup", "checked", 0),
            ("startup", "checked", True),
            ("startup", "failed", 1),
            ("direct", "checked", 1),
            ("direct", "alerted", 1),
        ]:
            data = example()
            data["sweeps"][job][field] = value
            self.assertIn("release_sweep", release_checks(data, SHA))

    def test_wrong_baseline_or_changed_persisted_results(self):
        data = example()
        data["prior"]["release"] = "a" * 40
        self.assertIn("scope_or_outstanding_approval", release_checks(data, SHA))
        for key in ("expanded_read", "rollback_result", "expanded_write"):
            data = example()
            data[key]["analysis_id"] = (
                data["candidate_result"]["analysis_id"] if key == "expanded_write" else 123
            )
            self.assertIn("result_or_duplicate", release_checks(data, SHA))


class ObservationsTests(unittest.TestCase):
    def test_proxy_compares_anonymous_and_session_responses_without_retaining_credentials(self):
        def reply(request):
            self.assertEqual(request.url.path, "/api/proxy/batch/one/results/csv")
            if "cookie" not in request.headers:
                return httpx.Response(anonymous)
            self.assertEqual(request.headers["cookie"], "dash_session=sample")
            return httpx.Response(200, content=payload)

        api = SimpleNamespace(cookies={"dash_session": "sample"})
        expected = {"csv_sha256": digest(b"contents")}
        path = "/api/v1/batch/one"
        with httpx.Client(base_url="http://test.invalid", transport=httpx.MockTransport(reply)) as web:
            anonymous, payload = 401, b"contents"
            self.assertEqual(proxy_result(web, api, path, expected),
                             {"anonymous_http": 401, "session_http": 200, **expected})
            for anonymous, payload in ((200, b"contents"), (401, b"different")):
                with self.assertRaises(RuntimeError):
                    proxy_result(web, api, path, expected)

    def test_old_migration_must_fail_for_the_expanded_revision_only(self):
        error = "FAILED: Can't locate revision identified by '0076_release_monitor'"
        with patch("release_drill.subprocess.run") as run:
            before = SimpleNamespace(cwd=Path("/tmp"), env={})
            run.return_value = SimpleNamespace(returncode=255, stdout=error)
            self.assertEqual(prior_migration_refusal(before),
                             {"exit_code": 255, "refused_revision": HEAD})
            for code, message in ((0, error), (255, "Connection refused"), (1, error),
                                  (255, error.replace(HEAD, PRIOR_SCHEMA))):
                run.return_value = SimpleNamespace(returncode=code, stdout=message)
                with self.assertRaises(RuntimeError):
                    prior_migration_refusal(before)

    def test_login_and_script_bytes_both_have_to_match(self):
        with tempfile.TemporaryDirectory() as root:
            frontend = Path(root)
            script = frontend / ".next/static/chunks/page.js"
            script.parent.mkdir(parents=True)
            script.write_bytes(b"original")
            page = SimpleNamespace(
                status_code=200,
                headers={"X-ProofShape-Build": SHA},
                text='<script src="/_next/static/chunks/page.js?v=1"></script>',
            )
            asset = SimpleNamespace(status_code=200, content=b"original")
            responses = {"/login": page, "/_next/static/chunks/page.js": asset}
            client = SimpleNamespace(get=responses.__getitem__)
            self.assertEqual(web_receipt(client, frontend, SHA)["scripts"], 1)
            with self.assertRaises(ValueError):
                web_receipt(client, frontend, PRIOR)
            asset.content = b"stale"
            with self.assertRaises(ValueError):
                web_receipt(client, frontend, SHA)
            for src in ("", "https://example.test/_next/static/a.js", "/_next/static/../x.js"):
                page.text = f'<script src="{src}"></script>'
                with self.assertRaises(ValueError):
                    web_receipt(client, frontend, SHA)

    def test_web_builds_ignore_overrides_and_candidate_runtime_supplies_conflicting_identity(self):
        safe = dict.fromkeys(["HOME", "TMPDIR", "PATH", "LANG"], "test")
        hidden = dict.fromkeys(
            [
                "PROOFSHAPE_BUILD_ID",
                "NEXT_PUBLIC_BUILD_SHA",
                "VERCEL_GIT_COMMIT_SHA",
                "GITHUB_SHA",
                "RENDER_GIT_COMMIT",
                "DATABASE_URL",
                "DASHBOARD_SESSION_SECRET",
            ],
            "untrusted",
        )
        for sha, building, expected in (
            (PRIOR, True, {"RENDER_GIT_COMMIT": PRIOR}),
            (PRIOR, False, dict.fromkeys(
                ["PROOFSHAPE_BUILD_ID", "NEXT_PUBLIC_BUILD_SHA", "GITHUB_SHA", "RENDER_GIT_COMMIT"], "0" * 40)),
            (PRIOR_WEB, True, {"RENDER_GIT_COMMIT": PRIOR_WEB}),
            (SHA, True, {"RENDER_GIT_COMMIT": SHA}),
            (
                SHA,
                False,
                dict.fromkeys(
                    ["PROOFSHAPE_BUILD_ID", "NEXT_PUBLIC_BUILD_SHA", "GITHUB_SHA", "RENDER_GIT_COMMIT"], PRIOR
                ),
            ),
        ):
            actual = web_environment(safe | hidden, sha, building=building)
            self.assertEqual({k: actual[k] for k in actual.keys() & hidden.keys()}, expected)

    def test_scheduled_job_must_succeed_and_direct_replay_must_preserve_next_due_time(self):
        expected = example()["sweeps"]
        name = "cron:sweep_release_alerts"
        result = {
            "t": 1,
            "f": name,
            "a": [],
            "k": {},
            "et": 1000,
            "s": True,
            "r": expected["startup"],
            "st": 1000,
            "ft": 1100,
        }
        queue = SimpleNamespace(
            scan_iter=lambda *, match: (
                ["arq:result:" + name + ":1000"] if match == "arq:result:" + name + ":*" else []
            ),
            get=lambda key: json.dumps(result),
        )
        with patch("release_drill.queued", return_value=expected["direct"]) as replay:
            self.assertEqual(verify_sweeps(queue, lambda _: "same", "local"), expected)
            replay.assert_awaited_once_with("local", "sweep_release_alerts")
            due = iter(["first", "second"])
            with self.assertRaisesRegex(RuntimeError, "repeated"):
                verify_sweeps(queue, lambda _: next(due), "local")
        result["s"] = False
        with self.assertRaisesRegex(RuntimeError, "scheduled"):
            startup_sweep(queue)

    def test_worker_reports_its_archive_and_source_despite_an_environment_override(self):
        with tempfile.TemporaryDirectory() as root:
            backend = Path(root) / "backend"
            worker = backend / "src/jobs/worker.py"
            worker.parent.mkdir(parents=True)
            worker.write_bytes(b"candidate")
            with tarfile.open(backend.parent / "backend.tar", "w", pax_headers={"comment": SHA}) as archive:
                archive.add(worker, arcname="backend/src/jobs/worker.py")
            manifest = {"release": SHA, "worker_source_sha256": worker_sources(backend)}
            modules = {"src.jobs": SimpleNamespace(worker=SimpleNamespace(__file__=str(worker)))}
            with patch.dict(sys.modules, modules), patch.dict(os.environ, PROOFSHAPE_BUILD_ID=PRIOR):
                answer = asyncio.run(release_probe({}, "single-use"))
                observed = worker_receipt(answer, "single-use", os.getpid(), manifest)
                self.assertEqual(observed["release"], SHA)
                self.assertNotIn("pid", observed)
                self.assertNotIn("single-use", str(observed))
                for key, bad in [("challenge", "replay"), ("pid", -1), ("release", PRIOR)]:
                    with self.assertRaises(ValueError):
                        worker_receipt({**answer, key: bad}, "single-use", os.getpid(), manifest)
                worker.write_bytes(b"other")
                changed = asyncio.run(release_probe({}, "single-use"))
                with self.assertRaises(ValueError):
                    worker_receipt(changed, "single-use", os.getpid(), manifest)
