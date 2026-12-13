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
from release_drill import verify, web_environment
from release_identity import (
    PRIOR,
    PRIOR_SCHEMA,
    WORKER_SCHEMA,
    release_probe,
    web_receipt,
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
        "bridge": {"schema": WORKER_SCHEMA},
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
            ("new_worker_prior_schema", "schema", PRIOR_SCHEMA, "traffic"),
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

    def test_next_runtime_cannot_inherit_release_overrides_or_application_secrets(self):
        safe = dict.fromkeys(["HOME", "TMPDIR", "PATH", "LANG"], "test")
        hidden = dict.fromkeys(
            [
                "PROOFSHAPE_BUILD_ID",
                "NEXT_PUBLIC_BUILD_SHA",
                "VERCEL_GIT_COMMIT_SHA",
                "GITHUB_SHA",
                "DATABASE_URL",
                "DASHBOARD_SESSION_SECRET",
            ],
            SHA,
        )
        self.assertFalse(set(hidden) & set(web_environment(safe | hidden)))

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
