"""The browser proof must reject missing, failed and silently truncated checks."""

import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from PIL import Image

from workspace_lab import (
    CONTRACTS,
    JOURNEYS,
    Lab,
    check_artifact,
    check_revision,
    failure_context,
    passed,
    signatures,
    validate_bundle,
)


class Proof(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.path = self.root / "access/results.json"
        self.path.parent.mkdir()
        self.valid = {"checks": [["unit switch", True], {"name": "guide", "pass": True}], "errors": []}
        self.write(self.valid)

    def write(self, doc):
        self.path.write_text(json.dumps(doc))

    def test_hosted_failure_identifies_the_source_without_copying_private_output(self):
        log = self.root / "access.log"
        log.write_text(
            "TimeoutError: waiting for test-person@example.test?token=demo\n"
            "    at file:///tmp/snapshot/scripts/enterprise/access-browser.mjs:54:13\n"
            "    at file:///tmp/snapshot/scripts/enterprise/a-private-value.mjs:45:1\n"
            "    at file:///tmp/snapshot/other.mjs:9:3"
        )
        self.write({"checks": [["test-person@example.test", True], ["token=demo", False]], "errors": ["demo"]})
        self.assertEqual(failure_context(self.root, self.root, "access"), {
            "locations": ["access-browser.mjs:54:13"], "attempted": 2,
        })
        self.path.write_text("truncated private data")
        log.unlink()
        self.assertEqual(failure_context(self.root, self.root, "access"), {})

    def test_requires_real_assertions(self):
        self.assertEqual(passed(self.path), 2)
        for bad in (
            [],
            {},
            [False],
            ["1"],
            [["click", 1]],
            [["click", False]],
            [["", True]],
            [["name", True, False]],
            [{"pass": True}],
            [{"name": "A", "pass": None}],
        ):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.write({**self.valid, "checks": bad})
                passed(self.path)
        for bad in (None, "error", ["uncaught"]):
            with self.subTest(error=bad), self.assertRaises(ValueError):
                self.write({**self.valid, "errors": bad})
                passed(self.path)

    def test_complete_bundle_only(self):
        self.path = self.root / "session/results.json"
        self.path.parent.mkdir()
        count = CONTRACTS["session"]["minimum"]
        labels = CONTRACTS["session"]["required"]
        checks = [[name, True] for name in labels]
        checks.extend([[f"step {i}", True] for i in range(count - len(checks))])
        self.write({"checks": checks, "errors": []})
        with self.assertRaisesRegex(ValueError, "missing paused-owner-320"):
            passed(self.path, "session")
        # Only the temporary verifier fixture uses a generated pattern.
        Image.linear_gradient("L").resize((320, 770)).save(self.path.parent / CONTRACTS["session"]["artifact"])

        manifest = {
            "source": "a" * 40,
            "tree": "b" * 40,
            "requested": ["session"],
            "checks": count,
            "passed": True,
            "journeys": {"session": {"checks": count, "passed": True}},
            "artifacts": signatures(self.root),
        }
        validate_bundle(self.root, manifest, ["session"])
        for edits in (
            {"artifacts": {}},
            {"checks": 1},
            {"source": "?"},
            {"journeys": {}},
            {"requested": ["session", "imports"]},
            {"passed": False},
        ):
            with self.subTest(edits=edits), self.assertRaises(ValueError):
                validate_bundle(self.root, {**manifest, **edits}, ["session"])
        with self.assertRaises(ValueError):
            validate_bundle(self.root, manifest, JOURNEYS)
        self.write({**self.valid, "checks": [["edited", True], ["extra", True]]})
        with self.assertRaises(ValueError):
            validate_bundle(self.root, manifest, ["session"])
        self.path.unlink()
        with self.assertRaises(ValueError):
            validate_bundle(self.root, manifest, ["session"])

    def test_self_consistent_replacements_do_not_establish_a_real_journey(self):
        for label, count in (("opened a page", 1), ("no page errors", 250)):
            with self.subTest(label=label):
                self.write({"checks": [[label, True]] * count, "errors": []})
                manifest = {
                    "source": "a" * 40,
                    "tree": "b" * 40,
                    "requested": ["access"],
                    "checks": count,
                    "passed": True,
                    "journeys": {"access": {"checks": count, "passed": True}},
                    "artifacts": signatures(self.root),
                }
                with self.assertRaises(ValueError):
                    validate_bundle(self.root, manifest, ["access"])

    def test_expected_outcomes_still_need_the_visual_evidence(self):
        rule = CONTRACTS["access"]
        checks = [[name, True] for name in rule["required"]]
        checks.extend([[f"step {i}", True] for i in range(rule["minimum"] - len(checks))])
        self.write({"checks": checks, "errors": []})
        with self.assertRaisesRegex(ValueError, "missing"):
            passed(self.path, "access")
        (self.path.parent / rule["artifact"]).write_bytes(b"no screenshot")
        with self.assertRaises(OSError):
            passed(self.path, "access")

    def test_a_valid_png_with_nothing_visible_is_not_a_browser_frame(self):
        frame = self.root / "access/zoom.png"
        for color in ("white", "black", "#a4a7ab"):
            with self.subTest(color=color), self.assertRaisesRegex(ValueError, "blank"):
                Image.new("RGB", (640, 406), color).save(frame)
                check_artifact(frame)

    def test_compare_the_run_with_an_independent_commit_and_tree(self):
        source, tree = "a" * 40, "b" * 40
        manifest = {"source": source, "tree": tree}
        check_revision(manifest, source, tree)
        for commit, files in ((source, "c" * 40), ("d" * 40, tree), (source[:7], tree)):
            with self.subTest(commit=commit, files=files), self.assertRaisesRegex(ValueError, "revision"):
                check_revision(manifest, commit, files)

    def test_timing_evidence_must_support_the_reported_result(self):
        timing = self.root / "timings.json"
        good = {"ms": [90, 50, 85, 78, 73], "median": 78, "limit": 2000}
        timing.write_text(json.dumps(good))
        check_artifact(timing)
        for edits in ({"median": 50}, {"limit": 3000}, {"ms": []}, {"ms": [2100] * 5, "median": 2100}):
            timing.write_text(json.dumps({**good, **edits}))
            with self.assertRaises(ValueError):
                check_artifact(timing)

    def test_location_history_exposes_only_its_old_fixture_and_cleans_up_on_failure(self):
        lab = Lab(self.root, self.root / "out", "a" * 40)
        locations = json.loads(lab.private["TENANT_KEYRING_JSON"])
        self.assertNotEqual(lab.org, lab.location_org)
        current = locations[lab.location_org]
        self.assertEqual(current["current"], "v2")
        self.assertEqual(locations[lab.org]["current"], "v1")
        exposed = []

        def interrupted(name, command, root, *, extra):
            self.assertNotIn("TENANT_KEYRING_JSON", extra)
            if name == "location":
                path = Path(extra["LOCATION_FIXTURE_FILE"])
                exposed.append(path)
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
                self.assertEqual(extra["CONTROLS_FIXTURE_ORG"], lab.location_org)
                record = json.loads(path.read_bytes())
                self.assertEqual(set(record), {"org", "region", "version", "key"})
                self.assertEqual(record["org"], lab.location_org)
                self.assertEqual(record["region"], "fixture-east")
                self.assertEqual(record["version"], "v1")
                self.assertTrue(record["key"] == current["keys"]["v1"])
                self.assertFalse(record["key"] in (current["keys"]["v2"], locations[lab.org]["keys"]["v1"]))
            else:
                self.assertNotIn("LOCATION_FIXTURE_FILE", extra)
                self.assertEqual(extra["CONTROLS_FIXTURE_ORG"], lab.org)
            raise RuntimeError("test interruption")

        with patch.object(lab, "process", side_effect=interrupted):
            for name in ("location", "controls", "location"):
                with self.assertRaisesRegex(RuntimeError, "test interruption"):
                    lab.exercise(name)
                self.assertFalse(any(path.exists() for path in exposed))

    def test_tests_exist(self):
        for name in JOURNEYS:
            self.assertGreaterEqual(len(CONTRACTS[name]["required"]), 2)
            suffix = "" if name == "planning-timing" else "-browser"
            self.assertTrue(Path(__file__).with_name(name + suffix + ".mjs").is_file())


if __name__ == "__main__":
    unittest.main()
