"""Synthetic measurements exercise the receipt reader only. No CAD code runs here."""

import copy
import io
import json
import os
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import nist
import reference_corpus as corpus
import reference_receipt as receipt


def row_for(case, control):
    def shape(item):
        high = [x + y for x, y in zip(item["min_mm"], item["xyz_mm"], strict=True)]
        return dict(xyz_mm=item["xyz_mm"], bounds_mm=[item["min_mm"], high],
                    volume_mm3=item["volume_mm3"], centre_mm=item["centre_mm"])

    def mesh(item):
        return dict(**shape(item), bodies=1, watertight=True, consistent_winding=True, status="geometry")

    stats = dict(exit=0, elapsed_s=1.25, peak_single_process_bytes=4096)
    row = {k: case[k] for k in ("id", "sha256", "family", "split", "drawing_sha256") if k in case}
    row["issues"] = []
    if case["expected"] != "geometry":
        row["production"] = dict(**stats, status=case["expected"], reason="Fixture refusal", http_status=400)
        return row
    row["production"] = {**mesh(case), **stats}
    if case["representation"] != "STL":
        attempt = dict(rung=0, outcome="ok", exit_codes=[], elapsed_s=0.25,
                       stages=[{"stage": "representation"}, {"stage": "return"}])
        row["production"].update(attempts=[attempt], recovery=dict(**mesh(control), attempts=[copy.deepcopy(attempt)]))
        row["reference"] = dict(**shape(case), **stats, status="observed", solids=1)
        row["annotations"] = dict(**stats, status="observed", units=[case["units"]],
                                  annotations=case.get("annotations", {}), interpretation="unreviewed")
    return row


def example_summary(revision, tree, run_id, attempt):
    cases = corpus.read_manifest()["cases"]
    report = dict(schema=2, authority=False, parser_revision=revision, worker_image="sha256:" + "8" * 64, platform="Linux-fixture",
                  archive_sha256=nist.EXPECTED, manifest_sha256=corpus.PINNED, probe_sha256=receipt.probe_hashes(),
                  versions={"python": "3.12", "gmsh": "4", "cadquery-ocp": "7", "trimesh": "4", "numpy": "2"},
                  annotation_review="unreviewed", qualified_estimates=0, outcome="pass", blocked_families=[],
                  native_exits=0, cases=[row_for(c, cases[0]) for c in cases])
    return receipt.summary(report, revision, tree, run_id, attempt)


class NativeReceiptTests(unittest.TestCase):
    identity = ("c" * 40, "a" * 40, "123", "2")

    def setUp(self):
        self.receipt = example_summary(*self.identity)

    def test_full_corpus_and_identity(self):
        checks = receipt.verify_summary(json.loads(json.dumps(self.receipt)), *self.identity)
        self.assertEqual((checks["cases"], checks["step_recoveries"], checks["ap242"], checks["refusals"]),
                         (12, 5, 2, 2))
        for i, wrong in enumerate(("d" * 40, "b" * 40, "122", "1")):
            identity = list(self.identity)
            identity[i] = wrong
            with self.subTest(index=i), self.assertRaises(ValueError):
                receipt.verify_summary(self.receipt, *identity)
        for change in ({"authority": True}, {"sha256": "1" * 64}, {"checks": {"cases": 12}}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                receipt.verify_summary(self.receipt | change, *self.identity)

    def test_hold_missing_duplicated_or_foreign_report(self):
        report = self.receipt["report"]
        rows = report["cases"]
        for change in ({"platform": "Darwin"}, {"worker_image": None}, {"probe_sha256": {}},
                       {"parser_revision": "a" * 40}, {"manifest_sha256": "f" * 64}, {"archive_sha256": None},
                       {"cases": rows[:-1]}, {"cases": rows[:-1] + rows[:1]}, {"cases": [*rows, rows[0]]},
                       {"outcome": "hold"}, {"native_exits": 1}, {"blocked_families": ["FTC07"]},
                       {"annotation_review": "approved"}, {"qualified_estimates": 1},
                       {"authority": True}, {"authority": 0}, {"authority": None}):
            with self.subTest(field=next(iter(change))), self.assertRaises(ValueError):
                receipt.summary(report | change, *self.identity)

    def test_completed_retry_does_not_erase_a_native_exit(self):
        report = self.receipt["report"]
        attempts = report["cases"][-1]["production"]["attempts"]
        attempts[0]["rung"] = 1
        attempts.insert(0, dict(rung=0, outcome="cpu_cap", elapsed_s=2, stages=[], exit_codes=[]))
        self.assertEqual(receipt.summary(report, *self.identity)["checks"]["step_recoveries"], 5)
        attempts[0]["outcome"] = "native_exit"
        with self.assertRaises(ValueError):
            receipt.summary(report, *self.identity)

    def test_rereads_damaged_measurements_even_with_pass_label(self):
        for path, value in (
            (("sha256",), "d" * 64), (("drawing_sha256",), "a" * 64), (("issues",), ["changed"]),
            (("annotations", "annotations", "dimensions", "direct_shape_links"), -1),
            (("annotations", "exit"), 1), (("production", "elapsed_s"), -1),
            (("reference", "peak_single_process_bytes"), 0), (("reference", "volume_mm3"), 1),
            (("production", "recovery", "volume_mm3"), 3000), (("production", "attempts"), []),
            (("production", "attempts", 0, "exit_codes"), [-11]),
            (("production", "attempts", 0, "stages"), []),
            (("production", "recovery", "attempts", 0, "outcome"), "native_exit"),
        ):
            report = copy.deepcopy(self.receipt["report"])
            field = next(r for r in report["cases"] if r["id"] == "FTC07-AP242")
            for key in path[:-1]:
                field = field[key]
            field[path[-1]] = value
            with self.subTest(path=path), self.assertRaises(ValueError):
                receipt.summary(report, *self.identity)

    def test_host_requires_built_image_and_an_unambiguous_receipt(self):
        revision, tree, run, attempt = self.identity
        env = dict(GITHUB_SHA=revision, GITHUB_RUN_ID=run, GITHUB_RUN_ATTEMPT=attempt)
        image = self.receipt["report"]["worker_image"]
        raw = json.dumps(self.receipt)
        with TemporaryDirectory() as tmp, patch.dict(os.environ, env), redirect_stderr(io.StringIO()):
            source, target = (Path(tmp) / name for name in ("native-report.json", "reference.json"))
            command = [str(source), str(target), "--image", image, "--tree", tree]
            source.write_text('{"version": 1,' + raw[1:])
            self.assertEqual(receipt.main(command), 1)
            source.write_text(raw)
            self.assertEqual(receipt.main([*command[:3], "sha256:" + "c" * 64, *command[4:]]), 1)
            self.assertFalse(target.exists())
            with redirect_stdout(io.StringIO()):
                self.assertEqual(receipt.main(command), 0)
            self.assertEqual(json.loads(target.read_bytes()), self.receipt)
            self.assertEqual(receipt.main(command), 1)

    def test_stale_or_missing_image_parser_rejected(self):
        with TemporaryDirectory() as folder:
            expected, image = (Path(folder) / name for name in ("expected", "image"))
            for directory in (image, expected):
                directory.mkdir()
                (directory / "parser.py").write_bytes(b"current")
            receipt.compare_source(image, expected)
            (image / "parser.py").write_bytes(b"stale")
            with self.assertRaises(ValueError):
                receipt.compare_source(image, expected)
            (image / "parser.py").unlink()
            with self.assertRaises(ValueError):
                receipt.compare_source(image, expected)
