"""Geometry checks must fail independently of one another."""

import copy
import unittest
from pathlib import Path
from unittest.mock import patch

import reference_corpus as corpus


class ReferenceTests(unittest.TestCase):
    def setUp(self):
        self.manifest = corpus.read_manifest()
        self.cases = {c["id"]: c for c in self.manifest["cases"]}

    def test_freeze_and_synthetic_sources(self):
        for case in self.cases.values():
            if "member" not in case:
                self.assertEqual(corpus.sha(corpus.materialize(case, None)), case["sha256"])
        with patch.object(corpus, "MANIFEST", Path(__file__)), self.assertRaisesRegex(ValueError, "frozen"):
            corpus.read_manifest()

    def test_disjoint_splits_are_enforced_before_parsing(self):
        for changes in (
            {"id": "metric"},
            {"family": "triangles", "split": "holdout"},
            {"sha256": self.cases["metric"]["sha256"], "split": "holdout", "family": "other"},
            {"bodies": 0},
            {"uncertainty_mm": 1},
            {"xyz_mm": [0, 1, 2]},
            {"license": ""},
        ):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                original = copy.deepcopy(self.manifest)
                original["cases"][0].update(changes)
                corpus.validate(original)

    def test_rejection_needs_reason_and_http_status(self):
        for name in ("bad-stl", "unsupported"):
            case = self.cases[name]
            production = {"status": case["expected"], "reason": "Invalid input", "http_status": 400}
            self.assertEqual(corpus.assess(case, {"production": production}), [])
            for change in ({"reason": ""}, {"status": "busy"}, {"http_status": 500}, {"status": "geometry"}):
                self.assertTrue(corpus.assess(case, {"production": production | change}))

    def test_orientation_and_scale(self):
        case = self.cases["mirror"]
        mesh = {
            "status": "geometry",
            "bodies": 1,
            "xyz_mm": case["xyz_mm"],
            "bounds_mm": [[-12, 0, 0], [0, 7, 5]],
            "watertight": True,
            "consistent_winding": True,
        }
        self.assertEqual(corpus.assess(case, {"production": mesh}), [])
        for change in ({"bounds_mm": [[0, 0, 0], [12, 7, 5]]}, {"xyz_mm": [v / 25.4 for v in case["xyz_mm"]]}):
            self.assertTrue(corpus.assess(case, {"production": mesh | change}))

    def test_native_and_recovery_failures_do_not_hide_behind_extents(self):
        case = self.cases["FTC07-AP242"]
        box = {
            "status": "geometry",
            "bodies": 1,
            "xyz_mm": [20, 15, 10],
            "watertight": True,
            "consistent_winding": True,
            "attempts": [{"outcome": "ok"}],
        }
        row = {
            "production": box | {"recovery": box, "xyz_mm": case["xyz_mm"]},
            "reference": {"solids": 1, "xyz_mm": case["xyz_mm"]},
            "annotations": {
                "units": [case["units"]],
                "annotations": {key: {"direct_shape_links": 1} for key in ("dimensions", "tolerances")},
            },
        }
        self.assertEqual(corpus.assess(case, row), [])
        for section, changes in (
            (
                "production",
                [
                    {"watertight": False},
                    {"consistent_winding": False},
                    {"bodies": 2},
                    {"recovery": {}},
                    {"attempts": []},
                    {"attempts": [{"outcome": "native_exit"}]},
                    {"xyz_mm": list(reversed(case["xyz_mm"]))},
                    {"status": "busy"},
                ],
            ),
            ("reference", [{"solids": 2}, {"xyz_mm": [1, 2, 3]}]),
            ("annotations", [{"units": ["MILLIMETRE"]}, {"annotations": {}}]),
        ):
            for change in changes:
                with self.subTest(change=change):
                    self.assertTrue(corpus.assess(case, row | {section: row[section] | change}))
