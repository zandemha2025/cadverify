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

from operations_drill import PHASES, release_checks
from release_drill import startup_sweep, verify, verify_sweeps, web_environment
from release_identity import (
    INTERMEDIATE_SCHEMA,
    PRIOR,
    PRIOR_SCHEMA,
    WORKER_SCHEMA,
    release_probe,
    web_receipt,
    worker_allowed,
    worker_receipt,
    worker_sources,
)
from release_policy import REQUIRED, ROLES, window

SHA = "b" * 40
HEAD = "0076_release_monitor"


def example():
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
        data[key] = {
            "release": commit,
            "schema": schema,
            "requirements_lock": "a" * 64,
            "image_digests": None,
            "signed_build_provenance": None,
            "frontend_lock": sign * 64,
            "worker_source_sha256": sign * 64,
            "web_build_sha256": sign * 64,
            "web_source_tree": sign * 40,
            "web_probe": {"release": commit, "http": 200, "scripts": 1, "scripts_sha256": sign * 64},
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
            "web": data[web]["release"],
            "api": data[api]["release"],
            "worker": probe["release"] if probe else None,
            "reported_schema": HEAD if api == "candidate" else None,
            "heartbeat_release": SHA if api == worker == "candidate" else None,
            "schema": data[schema]["schema"],
            "observed_at": start.isoformat(),
            "depth": int(phase == "backlog"),
            "web_probe": deepcopy(data[web]["web_probe"]),
            "worker_probe": probe,
            "healthy": bool(worker),
            "state": "ok" if worker else "unknown",
            "health_http": status,
            "deep_http": status,
            "admitted": phase
            in {"prior", "prior_bridge", "prior_expanded", "aligned", "drained", "rollback"},
        }
    for i, key in enumerate(
        ("prior_result", "compatible_result", "expanded_write", "candidate_result", "rollback_write")
    ):
        data[key] = {"analysis_id": i + 1, "persisted_rows": 1, "csv_sha256": f"{i:064x}"}
    data["expanded_read"] = dict(data["prior_result"])
    data["rollback_result"] = dict(data["candidate_result"])
    return data


class ReleaseReviewTests(unittest.TestCase):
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

    def test_altered_phases_are_rejected(self):
        original = example()
        for phase, field, replacement, problem in (
            ("stale_worker", "admitted", True, "traffic"),
            ("stale_web", "admitted", True, "traffic"),
            ("aligned", "web_probe", original["prior"]["web_probe"], "web_identity"),
            ("aligned", "worker_probe", original["observations"]["prior"]["worker_probe"], "worker_identity"),
            ("prior_expanded", "schema", PRIOR_SCHEMA, "traffic"),
            ("new_worker_prior_api", "schema", INTERMEDIATE_SCHEMA, "traffic"),
            ("stale_worker", "reported_schema", INTERMEDIATE_SCHEMA, "health_identity"),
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
            (PRIOR, True, {"NEXT_PUBLIC_BUILD_SHA": PRIOR}),
            (PRIOR, False, {}),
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
