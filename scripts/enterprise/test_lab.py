import json
import unittest
from pathlib import Path

import lab


class ScenarioTests(unittest.TestCase):
    def setUp(self):
        self.case = json.loads(Path(lab.__file__).with_name("scenarios.json").read_text())

    def test_spares(self):
        report = lab.spares(self.case["spares"])
        self.assertEqual(report["first_shortage"], {"day": 10, "units": 1})
        self.assertEqual(report["end_balance"], 0)
        self.assertEqual(report["overload_min"], {"mill": 120, "operator": 20, "inspection": 0})
        self.assertEqual(report["plant_holds"], {"X": "expired", "Y": "wrong commodity"})
        self.assertIsNone(report["realized_savings"])
        self.assertEqual([x["status"] for x in report["uses"]], ["review", "hold"])
        self.assertNotEqual(*[x["key"] for x in report["uses"]])

    def test_duplicate_or_missing_scope_is_rejected(self):
        case = self.case["spares"]
        case["usages"][1] = case["usages"][0].copy()
        with self.assertRaises(ValueError):
            lab.spares(case)
        case["usages"][1]["site"] = None
        with self.assertRaises(ValueError):
            lab.spares(case)

    def test_fit_and_unknowns(self):
        case = self.case["spares"]
        case["plants"][1]["approved_for"] = case["commodity"]
        case["free_minutes"]["mill"] = 360
        report = lab.spares(case)
        self.assertEqual(report["overload_min"]["mill"], 0)
        self.assertEqual(report["plant_holds"], {"X": "expired"})
        self.assertEqual(report["plan"], "hold")
        case["jobs"][1]["operator"] = None
        self.assertIsNone(lab.spares(case)["overload_min"]["operator"])

    def test_tooling_round_up_by_size(self):
        tools = self.case["tooling"]
        report = lab.tooling(tools)
        self.assertEqual(report["cycles"], 201)
        ref, new = report["options"]
        self.assertEqual((ref["short_min"], ref["total_cents"], ref["over_target_cents"]), (162, 28080, 1080))
        self.assertEqual((new["short_min"], new["total_cents"]), (42, 49080))
        tools["paired_yield_percent"] = 100
        self.assertEqual(lab.tooling(tools)["options"][0]["short_min"], 120)
        tools["paired_yield_percent"] = None
        self.assertEqual(lab.tooling(tools), {"plan": "hold", "missing": "paired yield"})

    def test_no_approval_when_cost_or_tool_life_fails(self):
        tools = self.case["tooling"]
        tools["shift_min"] = 1000
        self.assertEqual(lab.tooling(tools)["options"][0]["plan"], "hold")
        tools["target_cents_per_pair"] = 156
        self.assertEqual(lab.tooling(tools)["options"][0]["plan"], "review")
        tools["options"][0]["available_cycles"] = 200
        self.assertEqual(lab.tooling(tools)["options"][0]["plan"], "hold")

    def test_bad_yield(self):
        for y in (0, -1, 101, True, "90"):
            with self.assertRaises(ValueError):
                lab.tooling(dict(self.case["tooling"], paired_yield_percent=y))

    def test_replay(self):
        expected = Path(lab.__file__).resolve().parents[2] / "docs/enterprise/scenario-results.json"
        self.assertEqual(json.dumps(lab.run(self.case), indent=2, sort_keys=True) + "\n", expected.read_text())
        self.assertNotIn("portfolio", lab.run(self.case))
        self.assertIn("portfolio", lab.run(dict(self.case, portfolio={})))
        self.case["purpose"] = "real"
        with self.assertRaises(ValueError):
            lab.run(self.case)
