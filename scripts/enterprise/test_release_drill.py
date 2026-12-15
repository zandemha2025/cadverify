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
import release_drill as drill
import release_shares
from release_quiescence import COUNTS
from operations_drill import PHASES, release_checks
from release_drill import prior_migration_refusal, proxy_result, startup_sweep, verify, verify_sweeps, wait_until_empty, web_environment
from release_identity import (
    INTERMEDIATE_SCHEMA,
    MIGRATIONS,
    RECOVERY,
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
                "hold": phase in ("held", "rollback", "recovered", "fallback", "restored"),
                "http": [404 if denied else 200, 200],
                "body_sha256": [None if denied else "e" * 64, "f" * 64],
            }
            for phase, denied in (("prior", False), ("aligned", False), ("held", True),
                                  ("rollback", False), ("recovered", True), ("fallback", True), ("restored", True))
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
    for key, commit, schema, sign in (("prior", PRIOR, PRIOR_SCHEMA, "a"), ("candidate", SHA, HEAD, "b"),
                                       ("recovery", RECOVERY, HEAD, "c")):
        web_commit = prior_web if key == "prior" else commit
        data[key] = {
            "release": commit,
            "web_release": web_commit,
            "schema": schema,
            "requirements_lock": "a" * 64,
            "image_digests": None,
            "signed_build_provenance": None,
            "frontend_lock": ("a" if key == "prior" else "b") * 64,
            "migrations": ("a" * 40 if key == "prior" else MIGRATIONS),
            "api_source_tree": sign * 40,
            "web_app_tree": sign * 40,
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
            "reported_schema": HEAD if api != "prior" else None,
            "heartbeat_release": data[api]["release"] if api == worker != "prior" else None,
            "schema": data[schema]["schema"],
            "observed_at": (start + timedelta(seconds={"rollback": 3, "recovered": 5, "fallback": 7, "restored": 9}.get(phase, 0))).isoformat(),
            "web_started_at": (start + timedelta(seconds={"rollback": 2, "recovered": 4, "fallback": 6, "restored": 8}.get(phase, 0))).isoformat(),
            "depth": int(phase == "backlog"),
            "web_probe": deepcopy(data[web]["web_probe"]),
            "worker_probe": probe,
            "healthy": bool(worker),
            "state": "ok" if worker else "unknown",
            "health_http": status,
            "deep_http": status,
            "admitted": phase
            in {"prior", "aligned", "drained", "recovered", "fallback", "restored"},
        }
    for i, key in enumerate(
        ("prior_result", "compatible_result", "expanded_write", "candidate_result", "rollback_write")
    ):
        data[key] = {"analysis_id": i + 1, "persisted_rows": 1, "csv_sha256": f"{i:064x}", "mesh_sha256": f"{i + 20:064x}"}
    data["expanded_read"] = dict(data["prior_result"])
    data["rollback_result"] = dict(data["candidate_result"])
    data["checkpoint"] = {"files": 6, "sources": 4, "schema": HEAD, "marker_sha256": "e" * 64,
                          "files_sha256": "c" * 64, "dump_sha256": "a" * 64}
    data["source_drain"] = dict.fromkeys(COUNTS, 0)
    data["restored_drain"] = dict.fromkeys(COUNTS, 0)
    data["restored_sweeps"] = deepcopy(data["sweeps"])
    data["fallback_result"] = dict(data["candidate_result"])
    data["fallback_later"] = dict(data["rollback_write"])
    data["restored_prior"] = dict(data["prior_result"])
    data["restored_result"] = dict(data["candidate_result"])
    # A fresh cluster can reuse a later ID. Distinguish the bytes on the two branches of history.
    data["restored_write"] = {"analysis_id": 5, "persisted_rows": 1,
                              "mesh_sha256": "a" * 64, "csv_sha256": "b" * 64}
    common = {data[k]["mesh_sha256"]: digest(k.encode()) for k in
              ("prior_result", "compatible_result", "expanded_write", "candidate_result")}
    data["reopened"] = {
        "primary": {**common, data["rollback_write"]["mesh_sha256"]: digest(b"later")},
        "restored": {**common, data["restored_write"]["mesh_sha256"]: digest(b"fresh")},
    }
    data["isolation"] = {"later_on_primary": 1, "later_on_restore": 0,
                         "fresh_on_primary": 0, "fresh_on_restore": 1}
    data["proxy"] = {
        key: {"anonymous_http": 401, "session_http": 200, "csv_sha256": data[key + "_result"]["csv_sha256"]}
        for key in ("prior", "candidate", "rollback", "fallback", "restored")
    }
    return data


class ReleaseReviewTests(unittest.TestCase):
    def test_the_previous_rehearsal_is_insufficient_without_recovery(self):
        data = example()
        data.pop("recovery", None)
        self.assertIn("recovery_build", release_checks(data, SHA))

    def test_distinct_executable_sources_same_dependencies_and_migrations(self):
        for key in ("requirements_lock", "frontend_lock", "migrations", "web_source_tree", "web_app_tree",
                    "api_source_tree", "worker_source_sha256", "web_build_sha256", "release"):
            with self.subTest(key=key):
                data = example()
                compatible = key in ("requirements_lock", "frontend_lock", "migrations")
                data["recovery"][key] = "different" if compatible else data["candidate"][key]
                self.assertIn("recovery_build", release_checks(data, SHA))
        for key in ("release", "worker_source_sha256", "web_build_sha256"):
            data = example()
            data["recovery"][key] = data["prior"][key]
            self.assertIn("recovery_build", release_checks(data, SHA))
        data = example()
        data["candidate"]["migrations"] = data["recovery"]["migrations"] = "a" * 40
        self.assertIn("recovery_build", release_checks(data, SHA))

    def test_distinguish_in_place_fallback_and_fresh_restore(self):
        self.assertTrue({"fallback", "restored"} <= PHASES.keys())
        data = example()
        self.assertEqual(release_checks(data, SHA), [])
        for path, bad, code in (
            (("observations", "restored", "heartbeat_release"), SHA, "health_identity:restored"),
            (("observations", "restored", "web_started_at"), data["at"], "restore_sequence"),
            (("observations", "fallback", "admitted"), False, "traffic:fallback"),
            (("observations", "restored", "depth"), 1, "queue"),
            (("observations", "restored", "worker_probe"), data["observations"]["fallback"]["worker_probe"],
             "worker_identity:restored"),
            (("restored_sweeps", "direct", "checked"), 1, "restored_sweeps"),
            (("restored_sweeps", "startup", "checked"), True, "restored_sweeps"),
            (("checkpoint", "files_sha256"), "lost", "checkpoint"),
            (("checkpoint", "sources"), 3, "checkpoint"),
            (("restored_drain", "uploads"), 1, "checkpoint"),
            (("source_drain", "queue_after"), False, "checkpoint"),
            (("isolation", "later_on_restore"), 1, "isolation"),
            (("isolation", "later_on_restore"), False, "isolation"),
            (("isolation", "fresh_on_primary"), 1, "isolation"),
            (("fallback_result", "persisted_rows"), 2, "result_or_duplicate"),
            (("fallback_later", "csv_sha256"), "e" * 64, "result_or_duplicate"),
            (("restored_prior", "analysis_id"), 2, "result_or_duplicate"),
            (("restored_result", "mesh_sha256"), "f" * 64, "result_or_duplicate"),
            (("restored_write", "analysis_id"), data["candidate_result"]["analysis_id"], "result_or_duplicate"),
            (("restored_write", "mesh_sha256"), data["rollback_write"]["mesh_sha256"], "result_or_duplicate"),
        ):
            with self.subTest(path=path, bad=bad):
                broken = deepcopy(data)
                parent = broken
                for key in path[:-1]:
                    parent = parent[key]
                parent[path[-1]] = bad
                self.assertIn(code, release_checks(broken, SHA))
        for key in ("restored_drain", "source_drain", "checkpoint", "restored_sweeps", "isolation", "restored_write"):
            broken = deepcopy(data)
            del broken[key]
            self.assertTrue(release_checks(broken, SHA), key)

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
            ("fallback", "http", [200, 200]),
            ("restored", "http", [200, 200]),
            ("restored", "http", [404, 404]),
            ("restored", "rows_sha256", "a" * 64),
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
        for phase in ("prior", "candidate", "rollback", "fallback", "restored"):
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
        summary = operations_report.rollback_summary(sample, SHA)
        self.assertIn("uvicorn", summary)
        self.assertIn("incident hold", summary)
        self.assertIn("kept traffic closed", summary)
        for key in ("rollback_startup", "observations", "proxy", "rollback_result", "legacy_shares"):
            data = deepcopy(sample)
            del data[key]
            self.assertNotIn("uvicorn", operations_report.rollback_summary(data, SHA))
        sample["observations"]["rollback"]["admitted"] = True
        self.assertNotIn("uvicorn", operations_report.rollback_summary(sample, SHA))

    def test_independent_restore_requires_more_than_a_candidate_restart(self):
        sample = example()
        summary = operations_report.rollback_summary(sample, SHA)
        self.assertIn("second cluster", summary)
        self.assertNotIn("second cluster", operations_report.rollback_summary(sample, "e" * 40))
        self.assertIn("later write", summary)
        for key in ("checkpoint", "fallback_later", "restored_drain", "restored_sweeps", "isolation"):
            changed = deepcopy(sample)
            del changed[key]
            self.assertNotIn("second cluster", operations_report.rollback_summary(changed, SHA))
        sample["observations"]["restored"]["admitted"] = False
        self.assertNotIn("second cluster", operations_report.rollback_summary(sample, SHA))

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

    def test_reusing_one_csv_for_different_uploads_fails_even_if_the_proxies_agree(self):
        data = example()
        for record in (*data.values(), *data["proxy"].values()):
            if isinstance(record, dict) and "csv_sha256" in record:
                record["csv_sha256"] = "c" * 64
        self.assertIn("result_or_duplicate", release_checks(data, SHA))


class ResultTests(unittest.TestCase):
    header = b"filename,status,verdict,best_process,issue_count,duration_ms,analysis_url,error\n"
    row = b'box.stl,completed,pass,"Mill, 3 axes",0,28,/api/v1/analyses/first,\n'

    def read(self, content, *, saved="first", mesh="a" * 64, **changes):
        item = dict(filename="box.stl", status="completed", analysis_id=42, error_message=None,
                    verdict="pass", best_process="Mill, 3 axes", issue_count=0, duration_ms=28,
                    analysis_url="/api/v1/analyses/first")
        item.update(changes)

        def reply(request):
            if request.url.path.endswith("/items"):
                return httpx.Response(200, json={"items": [item], "has_more": False})
            if request.url.path.endswith("/results/csv"):
                return httpx.Response(200, content=content)
            return httpx.Response(200, json={"status": "completed"})

        def sql(query):
            if "count(*)" in query:
                return "1"
            self.assertIn("id=42", query)
            self.assertIn(drill.ORG, query)
            self.assertIn("a" * 64, query)
            return saved if mesh == "a" * 64 else ""

        with httpx.Client(base_url="http://test.invalid", transport=httpx.MockTransport(reply)) as client:
            return drill.read_result(client, drill.Submission("/api/v1/batch/one", "a" * 64), sql)

    def test_one_completed_export_matches_the_item_and_original_file(self):
        body = self.header + self.row
        self.assertEqual(self.read(body), {"analysis_id": 42, "persisted_rows": 1,
                                         "csv_sha256": digest(body), "mesh_sha256": "a" * 64})

    def test_a_filename_alone_does_not_identify_the_result(self):
        body = self.header + self.row
        for content in (
            b"box.stl", self.row, body.replace(b"verdict", b"label"),
            body + self.row.replace(b"box.stl", b"other.stl"), body.replace(b"completed", b"failed"),
            body.replace(b"/first", b"/other"), body.replace(b"pass", b"fail"),
            body.replace(b",0,28", b",1,28"), body.replace(b",28,", b",,"),
            body.replace(b",\n", b",skipped\n"), body.replace(b",\n", b',"open\n'),
        ):
            with self.subTest(content=content), self.assertRaises(RuntimeError):
                self.read(content)

    def test_a_consistent_row_and_item_cannot_substitute_for_the_original_analysis(self):
        body = self.header + self.row
        for changes in (dict(saved="another"), dict(mesh="e" * 64), dict(error_message="partial")):
            with self.subTest(changes=changes), self.assertRaises(RuntimeError):
                self.read(body, **changes)
        with self.assertRaises(RuntimeError):
            self.read(body.replace(b"/api/v1/analyses/first", b""), analysis_url="")


class ObservationsTests(unittest.TestCase):
    @staticmethod
    def retained_preview():
        mesh = "a" * 64
        status = {"mesh_hash": mesh, "format": "stl", "kept": True}
        headers = {"content-type": "model/gltf-binary", "x-mesh-source": "stl", "x-mesh-face-space": "analysis",
                   "x-mesh-original-faces": "12", "x-mesh-preview-faces": "12"}
        view = b"glTF" + (2).to_bytes(4, "little") + (24).to_bytes(4, "little") + b"0123456789ab"
        return mesh, status, headers, view

    def test_reopening_requires_the_original_and_its_3d_view(self):
        mesh, status, headers, view = self.retained_preview()

        def read(source=status, body=view, response_headers=headers, code=200):
            def reply(request):
                if request.url.path == f"/api/v1/parts/{mesh}/source-status":
                    return httpx.Response(200, json=source)
                self.assertEqual(request.url.path, f"/api/v1/parts/{mesh}/preview.glb")
                return httpx.Response(code, content=body, headers=response_headers)
            with httpx.Client(base_url="http://test.invalid", transport=httpx.MockTransport(reply)) as client:
                return drill.read_view(client, mesh)

        self.assertEqual(read(), view)
        for kwargs in (dict(source={**status, "kept": False}), dict(source={**status, "mesh_hash": "b" * 64}),
                       dict(body=view[:-1]), dict(body=b"not a preview"), dict(code=404),
                       dict(response_headers={**headers, "x-mesh-preview-faces": "0"})):
            with self.subTest(kwargs=kwargs), self.assertRaises((RuntimeError, httpx.HTTPStatusError)):
                read(**kwargs)

    def test_preview_honors_one_capacity_wait_and_still_checks_the_same_file(self):
        mesh, status, headers, view = self.retained_preview()
        preview = f"/api/v1/parts/{mesh}/preview.glb"

        def read(responses):
            def reply(request):
                self.assertEqual(request.method, "GET")
                if request.url.path == f"/api/v1/parts/{mesh}/source-status":
                    return httpx.Response(200, json=status)
                self.assertEqual(request.url.path, preview)
                return responses.pop(0)
            with httpx.Client(base_url="http://test.invalid", transport=httpx.MockTransport(reply)) as client:
                return drill.read_view(client, mesh)

        def busy(delay="5", code="org_at_capacity"):
            return httpx.Response(429, headers={"Retry-After": delay}, json={"code": code})

        with patch.object(drill.time, "sleep") as pause:
            self.assertEqual(read([busy(), httpx.Response(200, headers=headers, content=view)]), view)
            pause.assert_called_once_with(5)
        with patch.object(drill.time, "sleep") as pause:
            for response in (busy(""), busy("0"), busy("90"), busy("1.5"), busy(code="other"),
                             httpx.Response(403), httpx.Response(404), httpx.Response(500)):
                with self.subTest(response=response), self.assertRaises(httpx.HTTPStatusError):
                    read([response])
            pause.assert_not_called()
        truncated = httpx.Response(200, headers=headers, content=view[:-1])
        for second, error in ((busy(), httpx.HTTPStatusError), (truncated, RuntimeError)):
            with patch.object(drill.time, "sleep") as pause, self.assertRaises(error):
                read([busy("3"), second])
            pause.assert_called_once_with(3)

    def test_reopened_files_and_previews_must_match_the_two_histories(self):
        data = example()
        primary = data["reopened"]["primary"]
        restored = data["reopened"]["restored"]
        prior = data["prior_result"]["mesh_sha256"]
        new = data["restored_write"]["mesh_sha256"]
        self.assertEqual(release_checks(data, SHA), [])
        for bad in (None, {}, {"primary": restored, "restored": primary},
                    {"primary": primary, "restored": primary},
                    {"primary": primary, "restored": {**restored, prior: "1" * 64}},
                    {"primary": primary, "restored": {**restored, new: restored[prior]}},
                    {"primary": {**primary, new: restored[new]}, "restored": restored},
                    {"primary": primary, "restored": {key: val for key, val in restored.items() if key != new}}):
            with self.subTest(reopened=bad):
                self.assertIn("originals", release_checks({**data, "reopened": bad}, SHA))

    def test_recovery_reuses_the_archive_without_reusing_the_primary_store(self):
        release = object.__new__(drill.Release)
        release.sha, release.cwd = RECOVERY, Path("/archive/backend")
        release.manifest = {"release": RECOVERY}
        primary = {"DATABASE_URL": "primary", "REDIS_URL": "first", "HOME": "/first"}
        release.env = release.runtime(primary)
        fresh = {"DATABASE_URL": "second", "REDIS_URL": "empty", "HOME": "/second"}
        restored = release.rebound(fresh)
        self.assertEqual(release.env, release.runtime(primary))
        self.assertEqual(restored.env, release.runtime(fresh))
        self.assertNotIn("PYTHONPATH", fresh)
        self.assertEqual(restored.cwd, release.cwd)
        self.assertEqual(restored.env["PROOFSHAPE_BUILD_ID"], RECOVERY)
        self.assertEqual(restored.manifest, release.manifest)
        self.assertIsNot(restored.env, release.env)

    def test_isolation_reads_count_the_mesh_within_the_exercised_organization(self):
        queries = []
        mesh = "a" * 64
        def test_sql(query):
            queries.append(query)
            return "1"

        self.assertEqual(drill.analysis_count(test_sql, {"mesh_sha256": mesh}), 1)
        with self.assertRaises(RuntimeError):
            drill.analysis_count(test_sql, {"mesh_sha256": "unknown"})
        self.assertEqual(len(queries), 1)
        self.assertIn(drill.ORG, queries[0])
        self.assertIn(mesh, queries[0])

    def test_recovery_rejects_the_candidate_as_its_own_backup(self):
        with patch.object(drill, "git", side_effect=AssertionError("must fail before git")):
            with self.assertRaisesRegex(RuntimeError, "separate"):
                drill.validate_sources(RECOVERY)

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
