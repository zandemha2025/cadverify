"""Small offline controls and single-fault tests for one locally collected exercise."""

import argparse
import json
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch

import incident_review
import operations_drill as drill
from release_policy import _ineligible, load

SHA = "b" * 40


class ReviewTests(unittest.TestCase):
    def test_compensating_insert_does_not_hide_missing_record_or_tamper(self):
        before = {"orders": {"a": "one", "b": "two"}}
        after = {"orders": {"c": "one", "b": "three"}}
        self.assertEqual(
            incident_review.reconcile(before, after)["orders"],
            {"expected": 2, "changed": 1, "missing": 1, "additional": 1},
        )

    def test_side_database_success_without_service_receipt_stays_incomplete(self):
        from test_recovery_receipt import rehearsal
        from test_release_drill import example

        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for name, row in {**rehearsal(), "release-example.json": example()}.items():
                (root / name).write_text(json.dumps(row))
            complete, _ = drill.evaluate(root, SHA, [])
            self.assertTrue(complete["completed"], complete["checks_failed"])
            self.assertEqual(complete["decision"], "hold")

            (root / "recovery-0123456789ab.json").unlink()
            report, pin = drill.seal(root, SHA, [])
            self.assertFalse(report["completed"])
            self.assertEqual(report["errors"], [])
            self.assertEqual(report["checks_failed"], ["missing_or_invalid_receipt"])
            self.assertEqual(drill.verify(root, pin), report)
            self.assertIn("Incomplete exercise", (root / "review.html").read_text())
            with self.assertRaises(ValueError):
                drill.verify(root, "0" * 64)

    def test_altered_index_report_or_receipt_and_extra_objects_are_refused(self):
        for name in ["index.json", "review.html", "release-example.json", "extra.json"]:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                (root / "release-example.json").write_text("{}")
                _, pin = drill.seal(root, SHA, [])
                with (root / name).open("a") as fp:
                    fp.write(" ")
                with self.assertRaises(ValueError):
                    drill.verify(root, pin)

    def test_retained_review_survives_a_stylesheet_change(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            _, pin = drill.seal(root, SHA, [])
            with patch("operations_report.render", return_value="<html>new stylesheet</html>"):
                self.assertFalse(drill.verify(root, pin)["completed"])

    def test_report_escapes_untrusted_input_and_renders_without_scripts(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            _, pin = drill.seal(root, SHA, ["<script>bad()</script>", "حالة", "検証" * 90])
            drill.verify(root, pin)
            page = (root / "review.html").read_text()
            self.assertNotIn("<script", page)
            self.assertIn("&lt;script&gt;", page)
            self.assertIn("default-src 'none'", page)

    def test_repeated_json_fields_are_ambiguous(self):
        with tempfile.TemporaryDirectory() as temp:
            file = Path(temp) / "evidence.json"
            file.write_text('{"completed":false,"completed":true}')
            with self.assertRaises(ValueError):
                load(file)


def challenge(folder, pin):
    baseline = drill.verify(folder, pin)
    if not baseline["completed"]:
        raise ValueError("Exercise must pass before testing counterexamples")
    for file in folder.iterdir():
        if not _ineligible(file.read_bytes()):
            raise AssertionError(f"Local file could be relabeled for approval: {file.name}")
    receipts = drill.read_receipts(folder)
    cases = [
        (0, ("earlier_restrictions_replayed", "keys"), 0, "restriction_replay"),
        (0, ("verified_seconds",), 28800, "restore_budget_or_checkpoint"),
        (0, ("recovery_point_age_seconds",), 86400, "restore_budget_or_checkpoint"),
        (1, ("status",), "FAIL", "side_database"),
        (
            2,
            ("comparison", "consistent", "supplier_cost_evidence", "missing"),
            1,
            "restored_rows:supplier_cost_evidence",
        ),
        (2, ("comparison", "consistent", "usage_reviews", "changed"), 1, "restored_rows:usage_reviews"),
        *[
            (2, ("comparison", "consistent", table, "changed"), 1, "restored_rows:" + table)
            for table in ("tenant_data_holds", "tenant_control_events", "tenant_audit_deliveries",
                          "tenant_controlled_objects")
        ],
        (2, ("replayed_hold_targets_match",), False, "replayed_hold_scope"),
        (2, ("comparison", "earlier", "tenant_data_holds", "missing"), 1, "replayed_hold_scope"),
        (0, ("refused_changes",), [], "incomplete_preflight"),
        (0, ("audit_replay", "acknowledged"), True, "interrupted_audit_export"),
        (0, ("audit_replay", "digest"), "0" * 64, "interrupted_audit_export"),
        (2, ("audit_export", "ordered"), False, "interrupted_audit_export"),
        (2, ("audit_export", "verified"), False, "interrupted_audit_export"),
        (2, ("restored_activity", 0, "action"), "wrong.fixture", "unexpected_restore_activity"),
        (2, ("invitations", 1, "cad_sha256"), receipts[0]["drawings"]["B"], "drawing_or_restored_release"),
        (0, ("replacement_download_sha256",), "0" * 64, "drawing_or_restored_release"),
        (2, ("restored_releases", 0, "authorized"), False, "drawing_or_restored_release"),
        (0, ("restored_download_sha256",), "0" * 64, "drawing_or_restored_release"),
        (2, ("invitations", 1, "independent"), False, "recipient_manifest_or_review"),
        (2, ("invitations", 1, "approved_history"), False, "recipient_manifest_or_review"),
        (2, ("invitations", 0, "protected"), False, "wrong_drawing_containment"),
        (2, ("recipients",), 2, "unexpected_recipient_or_release"),
        (2, ("sent",), True, "internal_notice"),
        (2, ("drafted_at",), "2099-01-01T00:00:00Z", "internal_notice"),
        (3, ("pending_reviewers",), [], "scope_or_outstanding_approval"),
        (3, ("bridge", "candidate_allowed"), True, "scope_or_outstanding_approval"),
        (3, ("observations", "new_worker_prior_api", "admitted"), True, "traffic:new_worker_prior_api"),
        (3, ("observations", "aligned", "heartbeat_release"), None, "health_identity:aligned"),
        (3, ("observations", "aligned", "reported_schema"), "0071_workload", "health_identity:aligned"),
        (3, ("sweeps", "startup", "failed"), 1, "release_sweep"),
        (3, ("sweeps", "direct", "checked"), 1, "release_sweep"),
        (3, ("observations", "prior_expanded", "schema"), "0065_draft_editor", "traffic:prior_expanded"),
        (3, ("observations", "stale_worker", "admitted"), True, "traffic:stale_worker"),
        (3, ("observations", "stale_worker", "heartbeat_release"), baseline["candidate"], "health_identity:stale_worker"),
        (3, ("observations", "stale_web", "admitted"), True, "traffic:stale_web"),
        (3, ("prior", "web_release"), baseline["candidate"], "build_evidence"),
        (3, ("observations", "aligned", "web_probe", "scripts_sha256"), "0" * 64, "web_identity:aligned"),
        (3, ("observations", "aligned", "worker_probe", "source_sha256"), "0" * 64, "worker_identity:aligned"),
        (3, ("observations", "backlog", "depth"), 0, "queue"),
        (3, ("candidate_result", "persisted_rows"), 2, "result_or_duplicate"),
        (3, ("expanded_read", "csv_sha256"), "0" * 64, "result_or_duplicate"),
        (3, ("rollback_result", "csv_sha256"), "0" * 64, "result_or_duplicate"),
        (3, ("rollback_startup", "exit_code"), 0, "rollback_startup"),
        (3, ("observations", "rollback", "depth"), 1, "queue"),
        (3, ("proxy", "rollback", "anonymous_http"), 200, "proxy:rollback"),
        (3, ("diagnostic", "admitted"), True, "outage_scoring"),
    ]
    results = []
    for index, path, value, expected in cases:
        changed = deepcopy(receipts)
        row = changed[index]
        for key in path[:-1]:
            row = row[key]
        row[path[-1]] = value
        flags = drill.recovery_checks(*changed[:3]) + drill.release_checks(changed[3], baseline["candidate"])
        if expected not in flags:
            raise AssertionError(f"Accepted changed {path}: {flags}")
        results.append({"field": ".".join(map(str, path)), "caught": expected})
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--sha256", required=True)
    parser.add_argument(
        "--withhold-service",
        type=Path,
        help="Create a separate incomplete example containing only the side database receipt",
    )
    params = parser.parse_args()
    results = challenge(params.folder, params.sha256)
    if params.withhold_service:
        incomplete = params.withhold_service
        incomplete.mkdir(mode=0o700)
        side = next(params.folder.glob("postgres-restore-drill-*.json"))
        (incomplete / side.name).write_bytes(side.read_bytes())
        sha = load(params.folder / "index.json")["candidate"]
        data, pin = drill.seal(incomplete, sha, ["recovery:service_receipt_withheld"])
        if data["completed"] or drill.verify(incomplete, pin)["completed"]:
            raise AssertionError("A successful database receipt cannot prove restored service")
        results.append({"field": "missing service receipt", "caught": "incomplete", "sha256": pin})
    print(json.dumps(results, indent=2))
