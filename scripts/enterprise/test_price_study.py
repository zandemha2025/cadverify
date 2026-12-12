"""Real offline document and scenario checks. No supplier register or external service."""

import json
import os
import py_compile
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

TOOL = Path(__file__).with_name("price_study.py")


def run(folder, *args, expected=0, tool=TOOL):
    result = subprocess.run(
        [sys.executable, "-I", "-S", str(tool), *args, str(folder)],
        cwd=folder.parent,
        env={"HOME": str(folder.parent), "PATH": os.environ.get("PATH", "")},
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )
    if result.returncode != expected:
        raise AssertionError(result.stderr or result.stdout)
    return result.stdout + result.stderr


class PricePractice(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        work = tempfile.TemporaryDirectory()
        cls.addClassCleanup(work.cleanup)
        cls.root = Path(work.name)
        cls.folder = cls.root / "سعر تجريبي · 手順"
        cls.start = run(cls.folder)
        cls.artifact = cls.folder / "simulation.html"
        cls.html = cls.artifact.read_text(encoding="utf-8")
        raw = re.search(r'<script type="application/json" id="exercise">(.*?)</script>', cls.html).group(1)
        cls.exercise = json.loads(raw)
        cls.baseline = cls.exercise["scenarios"]["frozen-both"]

    def test_only_a_simulation_document_is_written(self):
        self.assertIn("Simulation only", self.start)
        self.assertIn(self.artifact.resolve().as_uri(), self.start)
        self.assertEqual(list(self.folder.iterdir()), [self.artifact])
        self.assertTrue(self.exercise["simulation_only"])
        self.assertEqual(len(self.exercise["scenarios"]), 16)
        self.assertIn("default-src 'none'", self.html)
        self.assertNotRegex(self.html, r"https?://|licensed_offer|approval_id|release_sha|provenance_locked")
        self.assertFalse(self.artifact.stat().st_mode & 0o077)

    def test_missing_bids_do_not_count_as_a_zero_or_leave_the_denominator(self):
        base = self.baseline
        self.assertEqual(base["coverage"], "3 of 4")
        self.assertEqual(base["average"], "16.7%")
        self.assertEqual(base["tail"], "30.0%")
        self.assertEqual(base["inside"], "2 of 3")
        self.assertEqual(base["parts"][-1]["target"], "No comparable bid")
        self.assertIsNone(base["parts"][-1]["error"])
        none = self.exercise["scenarios"]["frozen-neither"]
        self.assertEqual(none["coverage"], "2 of 4")
        self.assertEqual(none["average"], "25.0%")
        self.assertIsNone(none["parts"][0]["error"])

    def test_every_scenario_uses_the_median_and_keeps_the_other_parts_fixed(self):
        for name, outcome in self.exercise["scenarios"].items():
            estimate, available = name.split("-")
            sleeve = outcome["parts"][0]
            self.assertEqual(outcome["parts"][1:], self.baseline["parts"][1:])
            excluded = estimate == "skip" or available == "neither"
            self.assertEqual(outcome["coverage"], "2 of 4" if excluded else "3 of 4")
            if excluded:
                self.assertIsNone(sleeve["error"])
                continue
            price = {"both": 11, "each": 10, "lot": 12}[available]
            predicted = {"frozen": 11, "low": 8, "high": 14}[estimate]
            self.assertEqual(sleeve["target"], f"${price:.2f}")
            self.assertEqual(sleeve["error"], f"{(predicted - price) / price:+.1%}")
        self.assertEqual(self.baseline["parts"][0]["forecast"], "$11.00")

    def test_charges_apply_once_and_a_missing_charge_remains_unknown(self):
        sleeve, clip, cap, _ = self.baseline["parts"]
        each, lot = sleeve["bids"][:2]
        self.assertEqual((each["unit"], each["lot"], each["all"]), ("$10.00", "$100.00", "$13.00"))
        self.assertEqual((lot["unit"], lot["lot"], lot["all"]), ("$12.00", "$120.00", "$12.00"))
        hundred = clip["bids"][0]
        self.assertEqual((hundred["unit"], hundred["lot"]), ("$5.00", "$250.00"))
        self.assertIsNone(hundred["all"])
        self.assertIn("inspection", hundred["detail"].lower())
        self.assertEqual(cap["bids"][0]["all"], "$15.00")
        self.assertEqual(cap["target"], "$10.00")

    def test_bids_outside_scope_never_enter_the_comparison(self):
        currency, quantity, bundle = self.baseline["parts"][0]["bids"][2:]
        self.assertFalse(any(item["included"] for item in (currency, quantity, bundle)))
        self.assertIn("EUR", currency["source"])
        self.assertIn("exchange rate", currency["reason"])
        self.assertIn("100 units", quantity["reason"])
        self.assertIn("setup", bundle["reason"])
        for scenario in self.exercise["scenarios"].values():
            for bid in scenario["parts"][0]["bids"][2:]:
                self.assertFalse(bid["included"])
                for basis in ("unit", "lot", "all"):
                    self.assertIsNone(bid[basis])

    def test_declining_the_forecast_and_a_missing_reply_are_distinct(self):
        skipped = self.exercise["scenarios"]["skip-both"]["parts"][0]
        self.assertEqual(skipped["forecast"], "Declined")
        self.assertIn("declined", skipped["explanation"])
        self.assertEqual(sum(b["included"] for b in skipped["bids"]), 2)
        self.assertIn("No reply", self.baseline["parts"][-1]["bids"][0]["reason"])
        self.assertIn("Declined", self.baseline["parts"][1]["bids"][1]["reason"])
        omitted = self.baseline["omissions"]
        self.assertEqual(omitted["A"]["coverage"], "2 of 4")
        self.assertEqual(omitted["B"]["coverage"], "3 of 4")

    def test_byte_replay_and_tamper_refusal(self):
        folder = self.root / "again"
        run(folder)
        saved = folder / self.artifact.name
        self.assertEqual(saved.read_bytes(), self.artifact.read_bytes())
        self.assertIn("Replayed", run(folder, "--verify"))
        run(folder)
        saved.write_bytes(saved.read_bytes().replace(b"$11.00", b"$19.00"))
        changed = saved.read_bytes()
        for args in [("--verify",), ()]:
            self.assertIn("differ", run(folder, *args, expected=2))
            self.assertEqual(saved.read_bytes(), changed)

    def test_replay_uses_source_even_if_the_backend_has_stale_bytecode(self):
        root = self.root / "isolated"
        tool = root / "scripts/enterprise" / TOOL.name
        module = root / "backend/src/supplier_math.py"
        tool.parent.mkdir(parents=True)
        module.parent.mkdir(parents=True)
        shutil.copyfile(TOOL, tool)
        shutil.copyfile(TOOL.with_suffix(".html"), tool.with_suffix(".html"))
        original = (TOOL.resolve().parents[2] / "backend/src/supplier_math.py").read_bytes()
        module.write_bytes(b'raise RuntimeError("stale bytecode")'.ljust(len(original)))
        timestamp = module.stat().st_mtime
        py_compile.compile(
            str(module), doraise=True, invalidation_mode=py_compile.PycInvalidationMode.TIMESTAMP
        )
        module.write_bytes(original)
        os.utime(module, (timestamp, timestamp))
        self.assertIn("Replayed", run(self.folder, "--verify", tool=tool))

    def test_missing_or_linked_output_is_never_written_during_verification(self):
        folder = self.root / "absent"
        self.assertIn("missing", run(folder, "--verify", expected=2).lower())
        self.assertFalse(folder.exists())
        folder.mkdir()
        (folder / self.artifact.name).symlink_to(self.artifact)
        self.assertIn("link", run(folder, "--verify", expected=2).lower())
        self.assertIn("link", run(folder, expected=2).lower())


if __name__ == "__main__":
    unittest.main()
