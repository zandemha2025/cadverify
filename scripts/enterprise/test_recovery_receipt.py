"""Only the verified synthetic counts may enter the hosted work-package join."""

import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from copy import deepcopy
from hashlib import sha256
from pathlib import Path
from unittest.mock import patch

import incident_review
import operations_drill as drill
import recovery_receipt as receipt
from release_policy import _ineligible
from test_release_drill import SHA, example


class SummaryTests(unittest.TestCase):
    def setUp(self):
        self.identity = ("a" * 40, "b" * 40, "43", "2")
        self.summary = receipt.summary(*self.identity, "c" * 64, receipt.EXPECTED)

    def test_exact_summary_for_one_commit_tree_and_attempt(self):
        self.assertEqual(self.summary["version"], 2)
        self.assertEqual(receipt.verify_summary(self.summary, *self.identity), receipt.EXPECTED)
        for index, different in enumerate(("0" * 40, "d" * 40, "44", "3")):
            wrong = list(self.identity)
            wrong[index] = different
            with self.subTest(index=index), self.assertRaises(ValueError):
                receipt.verify_summary(self.summary, *wrong)
        with self.assertRaises(ValueError):
            receipt.verify_summary({**self.summary, "receipts_sha256": "d" * 64}, *self.identity)

    def test_rehash_cannot_authorize_a_partial_or_unsanitized_report(self):
        for key, value in (
            ("version", 1), ("authority", True), ("authority", 0), ("decision", "eligible"), ("notes", "unexpected"),
            ("receipts_sha256", "invalid"), ("checks", {"S09": self.summary["checks"]["S09"]}),
            ("run_id", "0"), ("attempt", "1.5"), ("tree", "other"), ("revision", "main"),
        ):
            row = {**self.summary, key: value}
            identity = [row[name] for name in ("revision", "tree", "run_id", "attempt")]
            with self.subTest(key=key):
                self.assert_rejected(row, identity)
        for package, measures in self.summary["checks"].items():
            for label in measures:
                for number in (True, 0, float(measures[label]), measures[label] + 1):
                    row = deepcopy(self.summary)
                    row["checks"][package][label] = number
                    self.assert_rejected(row, self.identity)

    def test_release_counts_come_from_the_observed_restore_and_fallback(self):
        report = example()
        self.assertEqual(receipt.release_counts(report), receipt.EXPECTED["S11"])
        for path, value in (
            (("rollback_startup", "exit_code"), 1),
            (("observations", "rollback", "admitted"), True),
            (("legacy_shares", "rollback", "http"), [404, 200]),
            (("fallback_later", "mesh_sha256"), "d" * 64),
            (("restored_result", "csv_sha256"), "e" * 64),
            (("restored_prior", "analysis_id"), 99),
            (("legacy_shares", "restored", "http"), [200, 200]),
            (("legacy_shares", "restored", "http"), [404, 404]),
            (("isolation", "later_on_restore"), 1),
            (("isolation", "fresh_on_primary"), 1),
            (("reopened", "restored"), {}),
            (("reopened", "primary"), {}),
            (("restored_write", "persisted_rows"), 0),
        ):
            changed = deepcopy(report)
            row = changed
            for key in path[:-1]:
                row = row[key]
            row[path[-1]] = value
            with self.subTest(path=path, value=value), self.assertRaises(ValueError):
                checks = {**receipt.EXPECTED, "S11": receipt.release_counts(changed)}
                receipt.summary(*self.identity, "c" * 64, checks)

    def assert_rejected(self, row, identity):
        del row["sha256"]
        row["sha256"] = sha256(json.dumps(row, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        with self.assertRaises(ValueError):
            receipt.verify_summary(row, *identity)


def rehearsal():
    """Small, synthetic facts through the same reconciliation as the private database capture."""
    at = "2026-01-20T14:00:00Z"
    earlier = {key: dict(expected=1, missing=0, changed=0, additional=0) for key in incident_review.FACTS}
    earlier["tenant_data_holds"].update(expected=2)
    current = deepcopy(earlier)
    earlier["tenant_data_holds"].update(changed=2)
    earlier["supplier_cost_evidence"].update(missing=1)
    earlier["supplier_evidence_reviews"].update(missing=1)
    current["supplier_transfers"].update(additional=9)
    current["decision_usages"].update(additional=1)
    current["tenant_control_events"].update(additional=sum(incident_review.RESTORED_ACTIONS.values()))
    audit = dict(count=1, digest="1" * 64, acknowledged=False)
    invite = dict(hash_matches=True, recipient_matches=True, revision_link=True, independent=True,
                  approved_history=True, issued_at=at, approval_seats=list(incident_review.SEATS),
                  released=[dict(kind="zip", at=at, sha256="original")])
    original = dict(invite, revision="B", manifest="first", cad_sha256="old", protected=True,
                    revoked=True, withdrawn=["quality"], denied=["cad", "preview", "reply", "zip"])
    replacement = dict(invite, revision="C", manifest="next", cad_sha256="updated", revoked=False,
                       withdrawn=[], released=[dict(kind="zip", at=at, sha256="new")])
    incident = dict(
        kind="simulation", checkpoint=at, invitations=[original, replacement], sent=False,
        comparison={"earlier": earlier, "consistent": current}, replayed_hold_targets_match=True,
        restored_releases=[dict(kind="zip", sha256="restored", authorized=True)],
        restored_activity=[dict(action=key, result="allowed", total=value)
                           for key, value in incident_review.RESTORED_ACTIONS.items()],
        recipients=1, issuing_organizations=1, all_releases=2, internal_only="private-test-text",
        audit_export=dict(audit, verified=True, ordered=True, recorded=audit["digest"]),
        drafted_at=at, next_update="2026-01-20T15:00:00Z",
    )
    recovery = dict(
        scope="Synthetic local database and files", restore_point_utc=at, verified_seconds=11,
        recovery_point_age_seconds=2, detection_seconds=0, containment_seconds=0, audit_replay=audit,
        counts={key: row["expected"] for key, row in current.items()}, follow_up={"operations": "retry"},
        timeline=dict.fromkeys(("manifest_B_received", "reported", "detected", "contained",
                                "verified_replacement", "restore_verified"), at),
        roles={key: key for key in ("technical_lead", "alternate", "privacy", "buyer", "communications")},
        draft_only="private-test-text", drawings={"B": "old", "C": "updated"},
        earlier_restrictions_replayed=dict(holds=2, disposed=1, grants=1, invitations=1,
                                           withdrawn_decisions=1, memberships=1, keys=1, public_links=1),
        refused_changes=["delivery", "event", "file", "hold", "policy", "receipt", "tombstone"],
        reconciled=dict(recipients=1, released=1, local_bodies=1, prior_copies_recallable=False,
                        manifest_sha256="first", zip_sha256="original"),
        replacement_download_sha256="new", restored_download_sha256="restored",
    )
    side = dict(run_id="0123456789ab", status="PASS", source_database_host="localhost",
                restore_database="pilot_restore_drill", public_table_count=1, dump_bytes=3, alembic_version_rows=1)
    return {"incident.json": incident, "recovery-0123456789ab.json": recovery,
            "postgres-restore-drill-0123456789ab.json": side}


class CaptureTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.identity = (SHA, "a" * 40, "43", "2")
        self.release = example()
        self.release["identity"] = dict(zip(("commit", "tree", "run_id", "run_attempt"), self.identity))
        self.rows = rehearsal()
        self.write()

    def summary(self):
        release_hash = sha256(incident_review.encode(self.release)).hexdigest()
        return drill.recovery_summary(self.folder, self.identity, self.release, release_hash)

    def write(self):
        for name, data in self.rows.items():
            (self.folder / name).write_text(json.dumps(data))

    def test_restore_and_recipient_reconciliation_emit_only_checked_counts(self):
        summary = self.summary()
        self.assertEqual(receipt.verify_summary(summary, *self.identity), receipt.EXPECTED)
        self.assertTrue(_ineligible(json.dumps(summary).encode()))
        self.assertNotIn("private-test-text", json.dumps(summary))
        self.assertEqual(summary["checks"]["S09"]["Restored tables reconciled"], 13)
        self.assertEqual(summary["checks"]["S10"]["Altered incident records refused"], 3)
        self.assertEqual(summary["checks"]["S11"]["Fresh writes persisted after restore"], 1)
        self.assertEqual(len(list(self.folder.iterdir())), 3)

    def test_release_hash_binds_the_private_report_without_disclosing_it(self):
        first = self.summary()
        original = sha256(incident_review.encode(self.release)).hexdigest()
        self.release["exceptions"].append("private-release-text")
        with self.assertRaises(ValueError):
            drill.recovery_summary(self.folder, self.identity, self.release, original)
        second = self.summary()
        self.assertNotEqual(first["receipts_sha256"], second["receipts_sha256"])
        self.assertNotIn("private-release-text", json.dumps(second))

    def test_release_must_match_the_current_checkout_run_and_attempt(self):
        for field, wrong in (("commit", "d" * 40), ("tree", "e" * 40), ("run_id", "12"), ("run_attempt", "3")):
            with self.subTest(field=field), patch.dict(self.release["identity"], {field: wrong}), \
                    self.assertRaises(ValueError):
                self.summary()
        del self.release["identity"]
        with self.assertRaises(ValueError):
            self.summary()

    def test_rehashed_release_needs_a_complete_and_independent_restore(self):
        for field in ("checkpoint", "restored_drain", "recovery"):
            with self.subTest(field=field), patch.dict(self.release, {field: None}), self.assertRaises(ValueError):
                self.summary()
        del self.release["observations"]["restored"]
        with self.assertRaises(ValueError):
            self.summary()

    def test_restored_data_needs_a_named_follow_up_with_an_action(self):
        for follow_up in ([], ["retry"], {}, {" ": "retry"}, {"owner": "\t"}, {"owner": 1},
                          {"owner": "retry", "another": None}):
            self.rows["recovery-0123456789ab.json"]["follow_up"] = follow_up
            self.write()
            with self.subTest(follow_up=follow_up), self.assertRaises(ValueError):
                self.summary()

    def test_correct_counts_cannot_hide_changed_holds_or_unauthorized_access(self):
        for path, changed in [
            (("comparison", "consistent", "tenant_data_holds", "changed"), 1),
            (("invitations", 0, "recipient_matches"), False),
            (("restored_releases", 0, "authorized"), False),
            (("sent",), True),
        ]:
            self.rows = rehearsal()
            row = self.rows["incident.json"]
            for field in path[:-1]:
                row = row[field]
            row[path[-1]] = changed
            self.write()
            with self.subTest(path=path), self.assertRaises(ValueError):
                self.summary()

    def test_no_result_if_reconciliation_accepts_deliberate_faults(self):
        with patch.object(drill, "recovery_checks", return_value=[]), self.assertRaises(ValueError):
            self.summary()

    def test_mixed_missing_and_additional_receipts_are_rejected(self):
        for name in self.rows:
            (self.folder / name).unlink()
            with self.subTest(name=name), self.assertRaises(ValueError):
                self.summary()
            self.write()
        for name in ("extra.json", "index.json", "review.html"):
            (self.folder / name).write_text("{}")
            with self.subTest(name=name), self.assertRaises(ValueError):
                self.summary()
            (self.folder / name).unlink()
        self.rows["postgres-restore-drill-0123456789ab.json"]["run_id"] = "ab1234567890"
        self.write()
        with self.assertRaises(ValueError):
            self.summary()

    def test_only_summary_survives_success_and_no_output_survives_failure(self):
        output = self.folder / "summary.json"
        dirs = []

        def capture(folder):
            dirs.append(folder)
            for name, row in self.rows.items():
                (folder / name).write_text(json.dumps(row))

        replay = self.release, sha256(incident_review.encode(self.release)).hexdigest()
        argv = ["operations_drill.py", "recovery", "--expect", self.identity[0], "--output", str(output)]
        with patch.object(sys, "argv", argv), patch.object(drill, "_identity") as identity, \
                patch.object(drill, "_capture", side_effect=capture) as run, \
                patch.object(drill, "_capture_release", return_value=replay) as release, \
                redirect_stdout(io.StringIO()) as out, redirect_stderr(out):
            identity.return_value = self.identity
            self.assertEqual(drill.main(), 0)
            self.assertEqual(receipt.verify_summary(json.loads(output.read_bytes()), *self.identity), receipt.EXPECTED)
            self.assertEqual(drill.main(), 2)
            run.assert_called_once()
            release.assert_called_once()
            self.assertEqual(release.call_args.args[1], self.identity)
            self.assertFalse(release.call_args.args[0].exists())
            output.unlink()
            identity.side_effect = [self.identity, (*self.identity[:3], "3")]
            self.assertEqual(drill.main(), 2)
            self.assertFalse(output.exists())
            identity.side_effect = None
            release.side_effect = ValueError("private-test-text")
            self.assertEqual(drill.main(), 2)
            self.assertFalse(output.exists())
            release.side_effect = None
            run.side_effect = subprocess.CalledProcessError(1, "private-test-text")
            self.assertEqual(drill.main(), 2)
            self.assertFalse(output.exists())
        self.assertNotIn("private-test-text", out.getvalue())
        self.assertTrue(all(not path.exists() for path in dirs))

    def test_wrong_workflow_or_checkout_cannot_start_a_drill(self):
        sha, tree, run, attempt = self.identity
        env = dict(GITHUB_ACTIONS="true", GITHUB_SHA=sha, GITHUB_RUN_ID=run, GITHUB_RUN_ATTEMPT=attempt)
        for key, bad in (("GITHUB_ACTIONS", "false"), ("GITHUB_SHA", tree),
                         ("GITHUB_RUN_ID", "x"), ("GITHUB_RUN_ATTEMPT", "0")):
            with self.subTest(key=key), patch.dict(os.environ, {**env, key: bad}, clear=True), \
                    patch.object(subprocess, "check_output", return_value=sha + "\n" + tree), \
                    patch.object(drill, "_capture") as run_drill, patch.object(drill, "_capture_release") as release:
                with self.assertRaises(ValueError):
                    drill.hosted_recovery(self.folder / "out", sha)
                run_drill.assert_not_called()
                release.assert_not_called()

    def test_capture_never_forwards_process_output_or_ambient_targets(self):
        with patch.dict(os.environ, {"PATH": "fixture", "DATABASE_URL": "must-not-inherit"}, clear=True), \
                patch.object(subprocess, "run") as child:
            drill._capture(self.folder)
        options = child.call_args.kwargs
        self.assertEqual(options["env"], {"PATH": "fixture"})
        self.assertTrue(options["check"])
        for stream in ("stdin", "stdout", "stderr"):
            self.assertEqual(options[stream], subprocess.DEVNULL)

    def test_release_child_returns_the_pinned_report_in_a_private_directory(self):
        directory = self.folder / "release"
        pin = sha256(incident_review.encode(self.release)).hexdigest()

        def child(command, **options):
            self.assertEqual(command[-5:], [str(directory), *self.identity])
            self.assertEqual(options["env"], {"PATH": "fixture"})
            self.assertEqual(options["cwd"], Path(drill.__file__).resolve().parent)
            for stream in ("stdin", "stdout", "stderr"):
                self.assertEqual(options[stream], subprocess.DEVNULL)
            self.assertEqual(directory.stat().st_mode & 0o077, 0)
            (directory / "release-0123456789ab.json").write_text(json.dumps(self.release, indent=2))
            (directory / "verified").write_text(pin)
            return subprocess.CompletedProcess(command, 0)

        with patch.dict(os.environ, {"PATH": "fixture", "DATABASE_URL": "must-not-inherit"}, clear=True), \
                patch.object(subprocess, "run", side_effect=child):
            self.assertEqual(drill._capture_release(directory, self.identity), (self.release, pin))

    def test_release_child_cannot_substitute_the_report_after_replay(self):
        def child(command, **options):
            path = directory / "release-0123456789ab.json"
            data = incident_review.encode(self.release)
            path.write_bytes(data)
            pin = directory / "verified"
            pin.write_text(sha256(data).hexdigest())
            if fault == "wrong file":
                path.rename(directory / "unreviewed.json")
            elif fault == "extra file":
                (directory / "release-123456789abc.json").write_bytes(data)
            elif fault == "symlink":
                outside = path.rename(self.folder / "outside.json")
                path.symlink_to(outside)
            elif fault == "wrong pin":
                pin.write_text("a" * 64)
            elif fault == "stale report":
                path.write_text(json.dumps({**self.release, "identity": {}}))
            return subprocess.CompletedProcess(command, 0)

        for fault in ("wrong file", "extra file", "symlink", "wrong pin", "stale report"):
            directory = self.folder / fault
            with self.subTest(fault=fault), patch.object(subprocess, "run", side_effect=child), \
                    self.assertRaises(ValueError):
                drill._capture_release(directory, self.identity)

    def test_release_failure_reports_only_a_known_phase(self):
        private = "record-98765 https://private.invalid/review"

        def child(command, **options):
            path = Path(command[-5]) / "release-0123456789ab.json"
            path.write_text(json.dumps({"observations": {"rollback": {}, private: {}}, "exceptions": [private]}))
            return subprocess.CompletedProcess(command, 1, stderr=private)

        output = self.folder / "summary.json"
        argv = ["operations_drill.py", "recovery", "--expect", self.identity[0], "--output", str(output)]
        with patch.object(sys, "argv", argv), patch.object(drill, "_identity", return_value=self.identity), \
                patch.object(drill, "_capture"), patch.object(subprocess, "run", side_effect=child) as run, \
                redirect_stdout(io.StringIO()) as out, redirect_stderr(io.StringIO()) as err:
            self.assertEqual(drill.main(), 2)
            self.assertIn("Release rehearsal stopped after rollback", err.getvalue())
            run.side_effect = subprocess.CalledProcessError(1, private)
            self.assertEqual(drill.main(), 2)
        self.assertFalse(output.exists())
        self.assertEqual(out.getvalue(), "")
        for marker in ("0123456789ab", "record-98765", "private.invalid"):
            self.assertNotIn(marker, err.getvalue())
