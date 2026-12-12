"""The browser proof must reject missing, failed and silently truncated checks."""

import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from workspace_lab import JOURNEYS, passed, validate_bundle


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
        from hashlib import sha256

        manifest = {
            "source": "a" * 40,
            "tree": "b" * 40,
            "requested": ["access"],
            "checks": 2,
            "passed": True,
            "journeys": {"access": {"checks": 2, "passed": True}},
            "artifacts": {"access/results.json": sha256(self.path.read_bytes()).hexdigest()},
        }
        validate_bundle(self.root, manifest, ["access"])
        for edits in (
            {"artifacts": {}},
            {"checks": 1},
            {"source": "?"},
            {"journeys": {}},
            {"requested": ["access", "imports"]},
            {"passed": False},
        ):
            with self.subTest(edits=edits), self.assertRaises(ValueError):
                validate_bundle(self.root, {**manifest, **edits}, ["access"])
        with self.assertRaises(ValueError):
            validate_bundle(self.root, manifest, JOURNEYS)
        self.write({**self.valid, "checks": [["edited", True], ["extra", True]]})
        with self.assertRaises(ValueError):
            validate_bundle(self.root, manifest, ["access"])
        self.path.unlink()
        with self.assertRaises(ValueError):
            validate_bundle(self.root, manifest, ["access"])

    def test_tests_exist(self):
        for name in JOURNEYS:
            suffix = "" if name == "planning-timing" else "-browser"
            self.assertTrue(Path(__file__).with_name(name + suffix + ".mjs").is_file())


if __name__ == "__main__":
    unittest.main()
