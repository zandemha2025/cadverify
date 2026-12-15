"""A portable exercise can only show the fixed planning engine results."""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import trial


class TrialTests(unittest.TestCase):
    def test_stock_covers_the_due_date_only_after_moving_the_receipt(self):
        stock = trial.cases()["stock"]
        self.assertEqual(stock, {
            12: [4, 4, -1, 0],
            9: [4, 5, 0, 0],
        })

    def test_capacity_feasibility_is_separate_from_price_and_approval(self):
        tools = trial.cases()["tools"]
        self.assertEqual(set(tools), {390, 450, 580})
        for free, minutes in tools.items():
            self.assertEqual(minutes, {"replace": 432, "refurbish": 552})
            self.assertEqual([free - minutes[k] for k in ("replace", "refurbish")],
                             {390: [-42, -162], 450: [18, -102], 580: [148, 28]}[free])

    def test_no_price_or_release_can_slip_into_the_exercise(self):
        original = trial.lab.tooling

        def changed(case):
            result = original(case)
            result["options"][0][key] = value
            return result

        for key, value in (("plan", "release"), ("total_cents", 0), ("required_min", 1), ("variance_cents", 0)):
            with self.subTest(field=key), patch.object(trial.lab, "tooling", changed):
                with self.assertRaises(ValueError):
                    trial.cases()

    def test_a_shortage_or_hold_cannot_be_hidden(self):
        original = trial.lab.spares

        def changed(case):
            result = original(case)
            result[key] = value
            return result

        for key, value in (("plan", "release"), ("first_shortage", None), ("realized_savings", 0)):
            with self.subTest(field=key), patch.object(trial.lab, "spares", changed):
                with self.assertRaises(ValueError):
                    trial.cases()

    def test_replay_checks_the_whole_file_and_run(self):
        with tempfile.TemporaryDirectory() as tmp:
            page = Path(tmp) / "decision.html"
            source = ("a" * 40, "42", "2")
            trial.write(page, *source)
            first = page.read_bytes()
            self.assertEqual(first, trial.document(*source))
            self.assertNotIn(b"DEMO-COM-01", first)
            self.assertNotIn(b"fee_cents", first)
            trial.verify(page, *source)
            for other in (("b" * 40, "42", "2"), ("a" * 40, "43", "2"), ("a" * 40, "42", "3")):
                with self.assertRaises(ValueError):
                    trial.verify(page, *other)
            page.write_bytes(first.replace(b"552", b"452"))
            with self.assertRaises(ValueError):
                trial.verify(page, *source)

    def test_only_an_exact_run_identity_can_be_displayed(self):
        for source in (("a" * 39, "1", "2"), ("a" * 40, "0", "1"), ("a" * 40, "2", "1\n"),
                       ("a" * 40, "<markup>", "1")):
            with self.subTest(source=source), self.assertRaises(ValueError):
                trial.document(*source)
