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


class SummaryTests(unittest.TestCase):
    def setUp(self):
        self.identity = ("a" * 40, "b" * 40, "43", "2")
        self.summary = receipt.summary(*self.identity, "c" * 64, receipt.EXPECTED)

    def test_exact_summary_for_one_commit_tree_and_attempt(self):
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
            ("authority", True), ("authority", 0), ("decision", "eligible"), ("notes", "unexpected"),
            ("receipts_sha256", "invalid"), ("checks", {"S09": self.summary["checks"]["S09"]}),
            ("run_id", "0"), ("attempt", "1.5"), ("tree", "other"), ("revision", "main"),
        ):
            row = {**self.summary, key: value}
            identity = [row[name] for name in ("revision", "tree", "run_id", "attempt")]
            with self.subTest(key=key):
                self.assert_rejected(row, identity)
        for package, measures in self.summary["checks"].items():
            for label in measures:
                for number in (True, 0, measures[label] + 1):
                    row = deepcopy(self.summary)
                    row["checks"][package][label] = number
                    self.assert_rejected(row, self.identity)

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
        self.identity = ("a" * 40, "b" * 40, "43", "2")
        self.rows = rehearsal()
        self.write()

    def write(self):
        for name, data in self.rows.items():
            (self.folder / name).write_text(json.dumps(data))

    def test_restore_and_recipient_reconciliation_emit_only_checked_counts(self):
        summary = drill.recovery_summary(self.folder, self.identity)
        self.assertEqual(receipt.verify_summary(summary, *self.identity), receipt.EXPECTED)
        self.assertTrue(_ineligible(json.dumps(summary).encode()))
        self.assertNotIn("private-test-text", json.dumps(summary))
        self.assertEqual(summary["checks"]["S09"]["Restored tables reconciled"], 13)
        self.assertEqual(summary["checks"]["S10"]["Altered incident records refused"], 3)
        self.assertEqual(len(list(self.folder.iterdir())), 3)

    def test_restored_data_needs_a_named_follow_up_with_an_action(self):
        for follow_up in ([], ["retry"], {}, {" ": "retry"}, {"owner": "\t"}, {"owner": 1},
                          {"owner": "retry", "another": None}):
            self.rows["recovery-0123456789ab.json"]["follow_up"] = follow_up
            self.write()
            with self.subTest(follow_up=follow_up), self.assertRaises(ValueError):
                drill.recovery_summary(self.folder, self.identity)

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
                drill.recovery_summary(self.folder, self.identity)

    def test_no_result_if_reconciliation_accepts_deliberate_faults(self):
        with patch.object(drill, "recovery_checks", return_value=[]), self.assertRaises(ValueError):
            drill.recovery_summary(self.folder, self.identity)

    def test_mixed_missing_and_additional_receipts_are_rejected(self):
        for name in self.rows:
            (self.folder / name).unlink()
            with self.subTest(name=name), self.assertRaises(ValueError):
                drill.recovery_summary(self.folder, self.identity)
            self.write()
        for name in ("extra.json", "index.json", "review.html"):
            (self.folder / name).write_text("{}")
            with self.subTest(name=name), self.assertRaises(ValueError):
                drill.recovery_summary(self.folder, self.identity)
            (self.folder / name).unlink()
        self.rows["postgres-restore-drill-0123456789ab.json"]["run_id"] = "ab1234567890"
        self.write()
        with self.assertRaises(ValueError):
            drill.recovery_summary(self.folder, self.identity)

    def test_only_summary_survives_success_and_no_output_survives_failure(self):
        output = self.folder / "summary.json"
        dirs = []

        def capture(folder):
            dirs.append(folder)
            for name, row in self.rows.items():
                (folder / name).write_text(json.dumps(row))

        argv = ["operations_drill.py", "recovery", "--expect", self.identity[0], "--output", str(output)]
        with patch.object(sys, "argv", argv), patch.object(drill, "_identity") as identity, \
                patch.object(drill, "_capture", side_effect=capture) as run, \
                redirect_stdout(io.StringIO()) as out, redirect_stderr(out):
            identity.return_value = self.identity
            self.assertEqual(drill.main(), 0)
            self.assertEqual(receipt.verify_summary(json.loads(output.read_bytes()), *self.identity), receipt.EXPECTED)
            self.assertEqual(drill.main(), 2)
            run.assert_called_once()
            output.unlink()
            identity.side_effect = [self.identity, (*self.identity[:3], "3"), self.identity]
            self.assertEqual(drill.main(), 2)
            self.assertFalse(output.exists())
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
                    patch.object(drill, "_capture") as run_drill, self.assertRaises(ValueError):
                drill.hosted_recovery(self.folder / "out", sha)
            run_drill.assert_not_called()

    def test_capture_never_forwards_process_output_or_ambient_targets(self):
        with patch.dict(os.environ, {"PATH": "fixture", "DATABASE_URL": "must-not-inherit"}, clear=True), \
                patch.object(subprocess, "run") as child:
            drill._capture(self.folder)
        options = child.call_args.kwargs
        self.assertEqual(options["env"], {"PATH": "fixture"})
        self.assertTrue(options["check"])
        for stream in ("stdin", "stdout", "stderr"):
            self.assertEqual(options[stream], subprocess.DEVNULL)
