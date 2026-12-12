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
        import math

        self.assertAlmostEqual(self.cases["warm-box"]["volume_mm3"], (20 * 15 - 9 * math.pi) * 10)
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
            {"relative_volume_tolerance": 0.2},
            {"volume_mm3": float("inf")},
            {"min_mm": [1]},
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
            "centre_mm": [-3, 1.75, 1.25],
            "volume_mm3": 70,
            "watertight": True,
            "consistent_winding": True,
        }
        self.assertEqual(corpus.assess(case, {"production": mesh}), [])
        for change in (
            {"bounds_mm": [[0, 0, 0], [12, 7, 5]]},
            {"bounds_mm": [[-12, 2, 0], [0, 9, 5]]},
            {"bounds_mm": [[-12, 0, 0], [1000, 7, 5]]},
            {"bounds_mm": [[-12, 0, 0], []]},
            {"xyz_mm": [v / 25.4 for v in case["xyz_mm"]]},
            {"centre_mm": [3, 1.75, 1.25]},
            {"volume_mm3": -70},
            {"volume_mm3": 68},
        ):
            self.assertTrue(corpus.assess(case, {"production": mesh | change}))

    def test_native_and_recovery_failures_do_not_hide_behind_extents(self):
        case = self.cases["FTC07-AP242"]
        box = {
            "status": "geometry",
            "bodies": 1,
            "xyz_mm": [20, 15, 10],
            "bounds_mm": [[0, 0, 0], [20, 15, 10]],
            "centre_mm": [10, 7.5, 5],
            "volume_mm3": 2717.26,
            "watertight": True,
            "consistent_winding": True,
            "attempts": [{"outcome": "ok"}],
        }
        shape = {
            "xyz_mm": case["xyz_mm"],
            "bounds_mm": [case["min_mm"], [x + y for x, y in zip(case["xyz_mm"], case["min_mm"])]],
            "volume_mm3": case["volume_mm3"],
            "centre_mm": case["centre_mm"],
        }
        row = {
            "production": box | {"recovery": box} | shape,
            "reference": {"status": "observed", "solids": 1} | shape,
            "annotations": {
                "status": "observed",
                "units": [case["units"]],
                "annotations": case["annotations"],
            },
        }
        self.assertEqual(corpus.assess(case, row), [])
        retry = row["production"] | {"attempts": [{"outcome": "cpu_cap"}, {"outcome": "ok"}]}
        self.assertEqual(corpus.assess(case, row | {"production": retry}), [])
        for group in ("dimensions", "tolerances", "datums"):
            for field in ("labels", "direct_shape_links"):
                damaged = copy.deepcopy(row)
                damaged["annotations"]["annotations"][group][field] -= 1
                self.assertTrue(corpus.assess(case, damaged))
        for section, changes in (
            (
                "production",
                [
                    {"watertight": False},
                    {"consistent_winding": False},
                    {"bodies": 2},
                    {"recovery": {}},
                    {"recovery": box | {"volume_mm3": 3000}},
                    {"recovery": box | {"bounds_mm": [[0, 0, 0], [20, 15, 200]]}},
                    {"attempts": []},
                    {"attempts": [{"outcome": "native_exit"}]},
                    {"attempts": [{"outcome": "busy"}]},
                    {"xyz_mm": list(reversed(case["xyz_mm"]))},
                    {"status": "busy"},
                ],
            ),
            ("reference", [{"status": "error"}, {"solids": 2}, {"xyz_mm": [1, 2, 3]}, {"volume_mm3": 123}]),
            ("annotations", [{"status": "error"}, {"units": ["MILLIMETRE"]}, {"annotations": {}}]),
        ):
            for change in changes:
                with self.subTest(change=change):
                    self.assertTrue(corpus.assess(case, row | {section: row[section] | change}))
