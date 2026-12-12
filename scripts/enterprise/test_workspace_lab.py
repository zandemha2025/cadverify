"""The browser proof must reject missing, failed and silently truncated checks."""

import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from PIL import Image
from workspace_lab import (
    CONTRACTS,
    JOURNEYS,
    check_artifact,
    check_revision,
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

    def test_tests_exist(self):
        for name in JOURNEYS:
            self.assertGreaterEqual(len(CONTRACTS[name]["required"]), 2)
            suffix = "" if name == "planning-timing" else "-browser"
            self.assertTrue(Path(__file__).with_name(name + suffix + ".mjs").is_file())


if __name__ == "__main__":
    unittest.main()
