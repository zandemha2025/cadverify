"""Negative controls for the release gate and acceptance evidence."""
import json
import subprocess
import sys
import tempfile
import unittest
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from pathlib import Path

import release_policy as policy
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from operations_report import render
from release_identity import INTERMEDIATE_SCHEMA, PRIOR, PRIOR_SCHEMA, PRIOR_WEB, WORKER_SCHEMA

END = datetime(2030, 1, 31, tzinfo=UTC)
SHA = "a" * 40


class ReleaseTests(unittest.TestCase):
    def test_diagnostic_recovery_cannot_erase_closed_traffic_or_unknowns(self):
        sample = {"file_class": "STL", "outcome": "completed", "duration_ms": 5, "queue_ms": 3}
        rows = [{**sample, "minute": (END - timedelta(minutes=i)).isoformat()} for i in range(1, 9)]
        rows[0]["admitted"] = False
        rows[1]["duration_ms"] = 11
        rows[2]["outcome"] = "timeout"
        rows[3]["outcome"] = "failed"
        rows[4]["queue_ms"] = 9
        rows[5]["admitted"] = "false"
        r = policy.window([*rows, rows[-1]], END, 10)
        self.assertEqual((r["good"], r["observed_bad"], r["unknown"]), (1, 4, 43195))
        self.assertEqual(
            r["bad_by_reason"],
            {
                "closed": 1,
                "late": 1,
                "failed": 1,
                "timeout": 1,
                "invalid": 2,
                "ambiguous": 1,
                "missing": 43192,
            },
        )
        self.assertEqual(sum(r["bad_by_reason"].values()), r["bad"])
        self.assertIsNone(r["availability_fraction"])
        self.assertEqual(r["by_class"]["STL"]["completed"], 3)

    def test_versions_must_be_exact_and_healthy(self):
        levels = {
            "web": SHA,
            "api": SHA,
            "worker": SHA,
            "schema": WORKER_SCHEMA,
            "reported_schema": WORKER_SCHEMA,
            "heartbeat_release": SHA,
            "state": "ok",
            "healthy": True,
            "health_http": 200,
            "deep_http": 200,
        }
        self.assertTrue(policy.release_ready(levels, SHA, WORKER_SCHEMA))
        for probe in levels:
            partial = {k: v for k, v in levels.items() if k != probe}
            with self.subTest(missing=probe):
                self.assertFalse(policy.release_ready(partial, SHA, WORKER_SCHEMA))
        for key, value in (
            ("api", "unknown"),
            ("worker", SHA[:7]),
            ("web", "b" * 40),
            ("schema", "0070_tenant_controls"),
            ("reported_schema", PRIOR_SCHEMA),
            ("reported_schema", None),
            ("heartbeat_release", PRIOR),
            ("heartbeat_release", None),
            ("state", "unknown"),
            ("state", "stale"),
            ("healthy", False),
            ("health_http", 503),
            ("deep_http", 503),
        ):
            with self.subTest(key=key, value=value):
                changed = {**levels, key: value}
                self.assertFalse(policy.release_ready(changed, SHA, WORKER_SCHEMA))
                self.assertFalse(policy.release_ready(changed, SHA, WORKER_SCHEMA, rehearsal=True))
        self.assertFalse(policy.release_ready(dict.fromkeys(levels, "unknown"), "unknown", "unknown"))
        self.assertFalse(policy.release_ready(levels, None, None))
        for schema in (PRIOR_SCHEMA, INTERMEDIATE_SCHEMA, "0077_unrecognized"):
            with self.subTest(schema=schema):
                early = dict(levels, schema=schema, reported_schema=schema)
                self.assertFalse(policy.release_ready(early, SHA, schema))
                self.assertFalse(policy.release_ready(early, SHA, schema, rehearsal=True))

    def test_only_the_pinned_prior_rehearsal_lacks_deep_build_and_schema_fields(self):
        levels = {
            "web": PRIOR_WEB,
            "api": PRIOR,
            "worker": PRIOR,
            "reported_schema": None,
            "heartbeat_release": None,
            "state": "ok",
            "healthy": True,
            "health_http": 200,
            "deep_http": 200,
        }
        for schema in (PRIOR_SCHEMA, INTERMEDIATE_SCHEMA, WORKER_SCHEMA):
            with self.subTest(schema=schema):
                previous = dict(levels, schema=schema)
                self.assertTrue(policy.release_ready(previous, PRIOR, schema, rehearsal=True))
                self.assertFalse(policy.release_ready(previous, PRIOR, schema))
                self.assertFalse(policy.release_ready(dict(previous, web=PRIOR), PRIOR, schema))
        current = dict(levels, schema=WORKER_SCHEMA, web=SHA, api=SHA, worker=SHA)
        self.assertFalse(policy.release_ready(current, SHA, WORKER_SCHEMA, rehearsal=True))
        for change in (
            {"state": "unknown"},
            {"heartbeat_release": SHA},
            {"reported_schema": PRIOR_SCHEMA},
            {"schema": "0077_unrecognized"},
        ):
            with self.subTest(change=change):
                mixed = {**levels, "schema": WORKER_SCHEMA, **change}
                self.assertFalse(policy.release_ready(mixed, PRIOR, mixed["schema"], rehearsal=True))

    def test_complete_thirty_days_and_missing_minutes(self):
        sample = {"file_class": "STEP", "outcome": "completed", "queue_ms": 5, "duration_ms": 900}
        records = [{**sample, "minute": (END - timedelta(minutes=i)).isoformat()} for i in range(1, 43201)]
        records[0].update(duration_ms=1001)
        records[1].update(outcome="failed")
        result = policy.window(records[:-214], END, 1000)
        self.assertEqual((result["bad"], result["unknown"], result["budget_minutes"]), (216, 214, 216))
        self.assertTrue(result["within_budget"])
        self.assertFalse(result["complete"])
        self.assertIsNone(result["availability_fraction"])
        self.assertEqual(result["by_class"]["STEP"]["completed"], 42985)
        self.assertFalse(policy.window(records[:-215], END, 1000)["within_budget"])
        self.assertEqual(policy.window(records, END, 1000)["availability_fraction"], 43198 / 43200)
        self.assertEqual(policy.window([records[3], records[3]], END, 1000)["good"], 0)
        self.assertEqual(policy.window([], END, 1000)["bad"], 43200)


class AcceptanceTests(unittest.TestCase):
    def test_local_review_cannot_be_signed_as_provider_evidence(self):
        manifest = {
            "candidate": SHA,
            "checks_failed": ["missing_or_invalid_receipt"],
            "completed": False,
            "files": {},
            "pending_reviewers": list(policy.ROLES),
        }
        payload = render(manifest).encode()
        sha = policy.digest(payload)
        self.records[sha] = payload
        self.packet["evidence"]["S09"].update(kind="provider", digest=sha)
        self.assertIn("evidence:S09", self.evaluate()["issues"])

    def test_missing_trust_and_signatures_each_have_an_owner(self):
        result = policy.assess(self.packet, self.scope, {}, {}, self.records, END)
        self.assertEqual(result["decision"], "hold")
        self.assertEqual(
            set(result["issues"]),
            {f"{issue}:{role}" for role in policy.ROLES for issue in ("trust", "approval")},
        )

    def test_local_and_failed_receipts_cannot_be_relabelled(self):
        for artifact in (
            {"decision": "hold"},
            {"environment": "disposable loopback", "passed": True},
            {"simulation_only": True, "status": "complete"},
            {"outcome": "fixture_pass"},
            {"outcome": "hold"},
            {"kind": "Practice"},
            {"status": "failed"},
            {"checks": [["Synthetic practice", True]], "errors": []},
            {"checks_failed": ["worker"]},
            {"scope": "Synthetic local operations", "completed": True},
            {"format": "scalecad/acceptance-draft/v1"},
            {"kind": "simulation"},
            {"source_database_host": "localhost"},
            {"completed": False},
            {"scope": "Synthetic local database and files"},
        ):
            payload = json.dumps(artifact).encode()
            sha = policy.digest(payload)
            self.records[sha] = payload
            self.packet["evidence"]["S11"]["digest"] = sha
            self.assertIn("evidence:S11", self.evaluate()["issues"])

    def test_ambiguous_claims_stay_on_hold_even_with_three_signatures(self):
        for extra in ({"status": "failed"}, {"simulation_only": True}, {"exception": "open"}):
            packet = deepcopy(self.packet)
            packet["evidence"]["S04"].update(extra)
            self.assertIn("evidence:S04", self.evaluate(packet)["issues"])

    def test_local_browser_results_are_not_provider_evidence(self):
        for record in ({"environment": "disposable loopback", "passed": True},
                       {"checks": [["Practice", True]], "errors": []}):
            payload = json.dumps(record).encode()
            sha = policy.digest(payload)
            self.records[sha] = payload
            self.packet["evidence"]["S02"].update(kind="provider", digest=sha)
            self.assertIn("evidence:S02", self.evaluate()["issues"])

    def test_ci_stage_and_combined_receipts_are_not_acceptance_evidence(self):
        self.assertEqual(self.evaluate()["decision"], "eligible")
        for kind in ("provider", "measured"):
            for receipt in (
                {"stage": "lab", "sha256": "1" * 64},
                {"package_count": 71, "scope": "Synthetic checks in one CI attempt."},
            ):
                with self.subTest(kind=kind, receipt=receipt):
                    record = {"revision": SHA, "authority": False, "packages": {}, **receipt}
                    raw = json.dumps(record).encode()
                    sha = policy.digest(raw)
                    self.records[sha] = raw
                    self.packet["evidence"]["S09"].update(kind=kind, digest=sha)
                    self.assertEqual(self.evaluate(), {"decision": "hold", "issues": ["evidence:S09"]})

    def test_local_build_and_upload_outputs_cannot_be_relabelled(self):
        build = {
            "claim": "CI_BUILD_PROOF",
            "source_sha": SHA,
            "backend_local_image_id": "sha256:" + "1" * 64,
            "frontend_local_image_id": "sha256:" + "2" * 64,
        }
        upload = {
            "revision": SHA, "schema": WORKER_SCHEMA, "manifest_sha256": "3" * 64,
            "cases": [{"case": "warm-box", "status": 200, "decisions": 1}], "qualified_estimates": 0,
        }
        corpus = {
            "schema": 2, "parser_revision": SHA, "manifest_sha256": "3" * 64, "outcome": "pass",
            "cases": [{"id": "warm-box", "issues": []}], "qualified_estimates": 0, "annotation_review": "unreviewed",
        }
        for slot, record in (
            ("image_digests", build),
            ("build_provenance", {"manifest": build}),
            ("build_provenance", {"image_manifest": build}),
            ("build_provenance", {"build_manifest": build}),
            ("S07", upload),
            ("S07", corpus),
            ("S07", {"report": corpus}),
            ("S07", {"report": {"authority": False, "revision": SHA}}),
            ("S11", {"report": {"kind": "simulation", "completed": True, "decision": "hold"}}),
        ):
            raw = json.dumps(record).encode()
            sha = policy.digest(raw)
            self.records[sha] = raw
            for kind in ("measured", "provider"):
                with self.subTest(slot=slot, kind=kind, fields=list(record)):
                    packet = deepcopy(self.packet)
                    packet["evidence"][slot].update(kind=kind, digest=sha)
                    self.assertEqual(self.evaluate(packet), {"decision": "hold", "issues": ["evidence:" + slot]})

    def test_unrelated_provider_manifests_and_measurements_remain_reviewable(self):
        deployed = {"claim": "DEPLOYED_IMAGES", "source_sha": SHA, "digest": "sha256:" + "1" * 64}
        for slot, record in (
            ("image_digests", {"manifest": deployed}),
            ("S07", {"report": {"manifest_sha256": "2" * 64, "cases": [{"status": 200}]}}),
        ):
            raw = json.dumps(record).encode()
            sha = policy.digest(raw)
            self.records[sha] = raw
            self.packet["evidence"][slot].update(kind="provider", digest=sha)
        self.assertEqual(self.evaluate()["decision"], "eligible")
        self.assertEqual(self.evaluate(approvals={})["decision"], "hold")

    def setUp(self):
        self.private = {name: Ed25519PrivateKey.generate() for name in policy.ROLES}
        self.pins = {name: (f"{name}-reviewer", key.public_key()) for name, key in self.private.items()}
        self.scope = {name: "synthetic-" + name for name in policy.SCOPE}
        self.scope.update(
            release=SHA,
            starts_at=(END - timedelta(days=1)).isoformat(),
            ends_at=(END + timedelta(days=1)).isoformat(),
        )
        self.records = {policy.digest(name.encode()): name.encode() for name in policy.REQUIRED}
        self.packet = {
            "scope": self.scope,
            "exceptions": [],
            "evidence": {
                name: {
                    "digest": policy.digest(name.encode()),
                    "kind": "measured",
                    "owner": "lab-owner",
                    "limitations": "fixture only",
                    "environment": self.scope["environment"],
                    "observed": self.scope["starts_at"],
                    "renew": self.scope["ends_at"],
                }
                for name in policy.REQUIRED
            },
        }

    def evaluate(self, packet=None, *, approvals=None, request=None, now=END):
        content = packet or self.packet
        if approvals is None:
            approvals = {role: key.sign(policy.message(content, role, self.pins[role][0])).hex()
                         for role, key in self.private.items()}
        return policy.assess(content, request or self.scope, approvals, self.pins, self.records, now)

    def test_holds_on_expiry_unsigned_changes_and_wrong_scope(self):
        self.assertEqual(self.evaluate()["decision"], "eligible")
        self.assertEqual(self.evaluate(approvals={})["decision"], "hold")
        for key in policy.SCOPE:
            self.assertEqual(self.evaluate(request={**self.scope, key: "changed"})["decision"], "hold", key)
        for changed in ({"kind": "simulation"}, {"kind": "planned"}, {"owner": ""},
                        {"environment": "somewhere"}, {"renew": END.isoformat()}, {"digest": "1"*64}):
            copy = deepcopy(self.packet)
            copy["evidence"]["S04"].update(changed)
            self.assertEqual(self.evaluate(copy)["decision"], "hold")
        self.assertEqual(self.evaluate(now=END + timedelta(days=1))["decision"], "hold")
        self.assertEqual(self.evaluate({**self.packet, "exceptions": ["open"]})["decision"], "hold")
        self.packet["evidence"].pop("S02")
        self.assertEqual(self.evaluate()["decision"], "hold")

    def test_forgery_malformed_approval_and_same_reviewer(self):
        signatures = {role: key.sign(policy.message(self.packet, role, self.pins[role][0])).hex()
                      for role, key in self.private.items()}
        for broken in ("zz", "aa" * 64, signatures["founder"]):
            self.assertEqual(self.evaluate(approvals={**signatures, "counsel": broken})["decision"], "hold")
        self.pins["counsel"] = self.pins["founder"]
        self.private["counsel"] = self.private["founder"]
        self.assertEqual(self.evaluate()["decision"], "hold")

    def test_assess_cli_reads_real_bytes_and_rejects_a_changed_or_missing_object(self):
        now = datetime.now(UTC)
        self.scope.update(starts_at=(now - timedelta(hours=1)).isoformat(),
                          ends_at=(now + timedelta(hours=1)).isoformat())
        for row in self.packet["evidence"].values():
            row.update(observed=self.scope["starts_at"], renew=self.scope["ends_at"])
        trust = {role: {"reviewer": person, "public_key": key.public_bytes_raw().hex()}
                 for role, (person, key) in self.pins.items()}
        signatures = {role: key.sign(policy.message(self.packet, role, self.pins[role][0])).hex()
                      for role, key in self.private.items()}
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            cmd = [sys.executable, policy.__file__, "assess", "--objects", folder]
            for name, value in {"packet": self.packet, "request": self.scope, "trust": trust, "signatures": signatures}.items():
                (root / name).write_text(json.dumps(value))
                cmd.extend(["--" + name, str(root / name)])
            for sha, content in self.records.items():
                (root / sha).write_bytes(content)

            def review():
                process = subprocess.run(cmd, check=False, capture_output=True, text=True)
                return process.returncode, json.loads(process.stdout)["decision"]

            self.assertEqual(review(), (0, "eligible"))
            changed = root / self.packet["evidence"]["S01"]["digest"]
            changed.write_bytes(b"modified")
            self.assertEqual(review(), (1, "hold"))
            changed.unlink()
            self.assertEqual(review(), (1, "hold"))
