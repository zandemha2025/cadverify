"""Offline controls for the U09 measurement and its cross-revision comparison."""

import copy
import json
import os
import unittest
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import queue_receipt as receipt

BASE = ("a" * 40, "b" * 40, "273", "1")
NEXT = ("e" * 40, "c" * 40, "274", "2")


def example_summary(revision, tree, run_id, attempt):
    trials = []
    for width, scale in ((1280, 1), (320, 2)):
        for i, t in enumerate([9000, 100, 150, 99, 200, 25, 12000]):
            trials.append(dict(width=width, index=i, mode="history" if i == 6 else "link",
                               before=True, opened=True, refreshed=True if i == 6 else None, after=True,
                               ms=dict(ready=t * scale, select=t / 2, restore=t + 20)))
    env = dict(arch="x64", platform="linux", cores=4, chromium="142.0.12.9", node="22.13.0")
    report = dict(revision=revision, run_id=run_id, attempt=attempt, environment=env, trials=trials,
                  fixture=dict(rows=1000, drafts=999, route="/app/decisions?site=Plant%20North&status=draft&offset=500",
                               page_size=50, occurrence="Gauge 0538"))
    return receipt.summary(report, revision, tree, run_id, attempt)


class QueueTimingTests(unittest.TestCase):
    def setUp(self):
        self.before = example_summary(*BASE)
        self.after = example_summary(*NEXT)

    def test_medians_exclude_warmup_and_reload_for_each_width(self):
        checks = receipt.verify_summary(self.before, *BASE)
        self.assertEqual(checks["medians_ms"], {
            "1280": {"ready": 100, "select": 50, "restore": 120},
            "320": {"ready": 200, "select": 50, "restore": 120},
        })
        self.assertEqual(checks["verified_returns"], 14)
        self.assertEqual(checks["comparison"], "not_run")
        changed = copy.deepcopy(self.before)
        changed["checks"]["medians_ms"]["320"]["select"] = 25
        with self.assertRaises(ValueError):
            receipt.verify_summary(changed, *BASE)

    def test_missing_duplicate_or_lost_selections_are_not_fast_successes(self):
        report = self.before["report"]
        rows = report["trials"]
        for trials in ([], rows[:-1], rows[:2] + rows[3:], [rows[0], *rows[:-1]]):
            with self.assertRaises(ValueError):
                receipt.summary(report | {"trials": trials}, *BASE)
        for i, change in (
            (0, {"before": False}), (2, {"opened": False}), (6, {"refreshed": False}),
            (7, {"after": False}), (11, {"width": 1280}), (10, {"index": 4}), (13, {"mode": "link"}),
        ):
            trials = copy.deepcopy(rows)
            trials[i].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                receipt.summary(report | {"trials": trials}, *BASE)
        for t in (0, -3, True, "56", float("nan"), float("inf")):
            trials = copy.deepcopy(rows)
            trials[3]["ms"]["select"] = t
            with self.subTest(invalid=t), self.assertRaises(ValueError):
                receipt.summary(report | {"trials": trials}, *BASE)

    def test_requires_the_same_fixture_commit_and_attempt(self):
        report = self.before["report"]
        for key, value in (("rows", 999), ("drafts", 1000), ("occurrence", "Gauge 0537"), ("page_size", 49)):
            with self.assertRaises(ValueError):
                receipt.summary(report | {"fixture": report["fixture"] | {key: value}}, *BASE)
        for i in range(4):
            wrong = list(BASE)
            wrong[i] = NEXT[i]
            with self.assertRaises(ValueError):
                receipt.verify_summary(self.before, *wrong)

    def test_slow_median_over_twenty_percent_is_an_investigation_only(self):
        report = self.after["report"]
        for trial in report["trials"][8:13]:
            trial["ms"].update(ready=240, select=60.001)
        current = receipt.summary(report, *NEXT)
        changes = receipt.compare(self.before, current, self.before["sha256"], current["sha256"])["medians"]
        self.assertTrue(changes["320"]["select"]["investigate"])
        self.assertFalse(changes["320"]["ready"]["investigate"])
        self.assertFalse(changes["1280"]["select"]["investigate"])

    def test_compare_rejects_unpinned_same_or_unmatched_observations(self):
        before, after = self.before, self.after
        with self.assertRaises(ValueError):
            receipt.compare(before, after, "0" * 64, after["sha256"])
        with self.assertRaises(ValueError):
            receipt.compare(before, before, before["sha256"], before["sha256"])
        for field, value in (("cores", 2), ("arch", "arm64"), ("chromium", "139.0.6.12")):
            report = copy.deepcopy(after["report"])
            report["environment"][field] = value
            other = receipt.summary(report, *NEXT)
            with self.assertRaises(ValueError):
                receipt.compare(before, other, before["sha256"], other["sha256"])
        with patch.object(receipt, "protocol", return_value="d" * 64), self.assertRaises(ValueError):
            receipt.compare(before, after, before["sha256"], after["sha256"])

    def test_collect_requires_the_verified_browser_trace(self):
        sha, tree, run, attempt = BASE
        env = dict(GITHUB_SHA=sha, GITHUB_RUN_ID=run, GITHUB_RUN_ATTEMPT=attempt)
        with TemporaryDirectory() as tmp, patch.dict(os.environ, env):
            folder = Path(tmp)
            trace = folder / receipt.TRACE
            trace.parent.mkdir()
            trace.write_text(json.dumps(self.before["report"]))
            status = dict(source=sha, tree=tree, passed=True, journeys={"queue": {"passed": True}},
                          artifacts={receipt.TRACE: sha256(trace.read_bytes()).hexdigest()})
            (folder / "status.json").write_text(json.dumps(status))
            self.assertEqual(receipt.collect(folder, sha, tree), self.before)
            trace.write_text(json.dumps(self.before["report"], indent=2))
            with self.assertRaises(ValueError):
                receipt.collect(folder, sha, tree)
            trace.write_text('{"revision": "other",' + json.dumps(self.before["report"])[1:])
            with self.assertRaises(ValueError):
                receipt.read(trace)
