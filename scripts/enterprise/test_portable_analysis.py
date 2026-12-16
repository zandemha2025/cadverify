"""The bushing comparison must withhold timing summaries when results differ."""

import json
import subprocess
import unittest
from unittest.mock import patch

import portable_analysis as study


def trial(**changes):
    row = {
        "identity": {"api_sha256": "unchanged", "wall_sha256": "same"},
        "analysis_cpu_s": 12,
        "pricing_cpu_s": 3,
        "peak_rss_bytes": 1024,
    }
    return subprocess.CompletedProcess([], 0, json.dumps(row | changes))


class PortableTests(unittest.TestCase):
    def test_comparison_alternates_five_pairs_and_keeps_exit_codes(self):
        samples = [trial(analysis_cpu_s=n) for n in range(1, 11)]
        with patch.object(subprocess, "run", side_effect=samples) as run:
            report = study.compare(["probe"])
        self.assertEqual(
            [call.args[0][-1] for call in run.call_args_list],
            ["exhaustive", "current"] * 5,
        )
        self.assertEqual([row["exit_code"] for row in report["trials"]], [0] * 10)
        self.assertEqual(
            report["summary"]["current"]["analysis_cpu_s"],
            {"min": 2, "median": 6, "max": 10},
        )

    def test_partial_or_failed_work_never_supplies_a_timing_comparison(self):
        for bad in (
            trial(identity={"api_sha256": "changed", "wall_sha256": "same"}),
            trial(identity={"api_sha256": "unchanged", "wall_sha256": "changed"}),
            subprocess.CompletedProcess([], 137, ""),
            subprocess.CompletedProcess([], 0, "no result"),
            trial(identity={}),
            trial(analysis_cpu_s=0),
            trial(pricing_cpu_s=float("nan")),
        ):
            with (
                self.subTest(bad=bad),
                patch.object(subprocess, "run", side_effect=[trial(), bad]),
            ):
                report = study.compare(["probe"])
                self.assertNotIn("summary", report)
                self.assertTrue(report["error"])
                self.assertEqual(report["trials"][-1]["exit_code"], bad.returncode)

    def test_changed_input_fails_before_geometry_import(self):
        with (
            patch.object(study.FIXTURE.__class__, "read_bytes", return_value=b"wrong"),
            self.assertRaisesRegex(ValueError, "bushing"),
        ):
            study.measure("current")
